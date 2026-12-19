"""Aide à la configuration (bonnes pratiques) et explication des alertes de santé Ceph."""
from __future__ import annotations

import re
import statistics

from .actions import hosts, is_in, walk

GIB = 1024 ** 3


def parse_rules(text: str) -> list[dict]:
    out = []
    for m in re.finditer(r"rule\s+(\S+)\s*\{(.*?)\}", text or "", re.S):
        body = m.group(2)
        take = re.search(r"step take (\S+)(?: class (\S+))?", body)
        leaf = re.search(r"step (?:chooseleaf|choose) (?:firstn|indep) \S+ type (\S+)", body)
        typ = re.search(r"\btype (replicated|erasure)\b", body)
        out.append({"name": m.group(1), "type": typ.group(1) if typ else "?",
                    "root": take.group(1) if take else "?", "device_class": take.group(2) if take and take.group(2) else None,
                    "failure_domain": leaf.group(1) if leaf else "osd"})
    return out


def F(sev, title, detail, action=None, label=None, params=None, link=None):
    f = {"sev": sev, "title": title, "detail": detail}
    if action:
        f["action"] = {"name": action, "params": params or {}, "label": label or "Corriger"}
    if link:
        f["link"] = link
    return f


def advise(status: dict, pools: list[dict], tree: dict, flags: set[str], rules: list[dict],
           memory: dict[str, int], networks: tuple[str, str], mons: int) -> list[dict]:
    out = []
    hs = hosts(tree)
    nh = len(hs)
    osds = [o for lst in hs.values() for o in lst]
    classes = {o.get("device_class") for o in osds if o.get("device_class")}
    rule_by = {r["name"]: r for r in rules}

    # --- topologie ---
    if nh < 3:
        out.append(F("crit", f"{nh} nœud(s) Ceph seulement",
                     "Avec moins de 3 nœuds, un pool size=3 ne peut pas placer ses copies sur 3 nœuds distincts, "
                     "et la perte d'un nœud bloque souvent les écritures."))
    if mons and (mons < 3 or mons % 2 == 0):
        out.append(F("warn", f"{mons} moniteur(s)",
                     "Il faut un nombre impair de moniteurs, 3 au minimum (5 au-delà d'une dizaine de nœuds), "
                     "pour garder le quorum si l'un d'eux tombe."))

    # --- pools ---
    for p in pools:
        name = p.get("pool_name")
        if name and name.startswith("."):
            continue
        ec = p.get("type") == "erasure" or "erasure" in str(p.get("erasure_code_profile", "")) or bool(p.get("erasure_code_profile"))
        size, ms = p.get("size") or 0, p.get("min_size") or 0
        if not ec:
            if size and size < 3:
                out.append(F("warn", f"Pool {name} : size={size}",
                             "Moins de 3 copies : une seule panne pendant une reconstruction peut perdre des données.",
                             "pool_update", "Passer à size=3", {"name": name, "size": 3, "min_size": 2}))
            if ms and ms < 2:
                out.append(F("crit", f"Pool {name} : min_size={ms}",
                             "Ceph accepte des écritures avec une seule copie valide. C'est la cause classique de perte de données.",
                             "pool_update", "Passer min_size à 2", {"name": name, "min_size": 2}))
            elif size >= 2 and ms == size:
                out.append(F("warn", f"Pool {name} : min_size = size ({ms})",
                             "La moindre panne bloque les écritures du pool. La valeur usuelle est size − 1.",
                             "pool_update", f"Passer min_size à {size - 1}", {"name": name, "min_size": size - 1}))
            r = rule_by.get(p.get("crush_rule_name"))
            if r and r["failure_domain"] == "host" and nh < size:
                out.append(F("crit", f"Pool {name} : {size} copies pour {nh} nœuds",
                             "La règle place une copie par nœud : avec trop peu de nœuds, les PG restent dégradées."))
            if r and len(classes) > 1 and not r["device_class"]:
                out.append(F("warn", f"Pool {name} : règle « {r['name']} » sans classe de disques",
                             f"Le cluster mélange {', '.join(sorted(classes))}. Sans classe dans la règle, les données "
                             "se répartissent sur tous les types de disques et les plus lents freinent tout le pool."))
        if p.get("pg_autoscale_mode") == "off":
            out.append(F("info", f"Pool {name} : autoscaler des PG désactivé",
                         "Sauf besoin précis, laisser Ceph ajuster le nombre de PG évite les mauvais dimensionnements.",
                         "pool_update", "Activer l'autoscaler", {"name": name, "pg_autoscale": "on"}))

    # --- flags ---
    for f in sorted(flags):
        out.append(F("warn", f"Flag {f} posé",
                     "Ce flag est prévu pour une maintenance courte. Oublié, il empêche Ceph de se réparer seul.",
                     "flag_set", f"Retirer {f}", {"flag": f, "value": False}))

    # --- remplissage et équilibre ---
    used = [(o, float(o.get("percent_used") or 0)) for o in osds if is_in(o) and o.get("status") == "up"]
    if used:
        vals = [u for _, u in used]
        top = max(used, key=lambda x: x[1])
        if top[1] >= 85:
            out.append(F("crit", f"{top[0].get('name')} rempli à {top[1]:.0f} %",
                         "Au-delà de 85 % (nearfull), Ceph prévient. À 90 %, il bloque le backfill. À 95 %, il bloque les écritures. "
                         "Ajoute de la capacité ou supprime des données."))
        elif top[1] >= 75:
            out.append(F("warn", f"{top[0].get('name')} rempli à {top[1]:.0f} %",
                         "Garde de la marge : la perte d'un nœud redistribue ses données sur les autres OSD."))
        if len(vals) > 2 and max(vals) - min(vals) > 20:
            out.append(F("warn", f"Remplissage déséquilibré ({min(vals):.0f} % → {max(vals):.0f} %)",
                         "Écart de plus de 20 points entre OSD. Active l'équilibreur : « ceph balancer mode upmap » puis "
                         "« ceph balancer on » (non exposé par l'API Proxmox)."))
    weights = {h: sum(float(o.get("crush_weight") or 0) for o in lst) for h, lst in hs.items()}
    if len(weights) > 1 and min(weights.values()) > 0 and max(weights.values()) / min(weights.values()) > 1.3:
        out.append(F("info", "Capacité inégale entre nœuds",
                     "Le plus gros nœud a plus de 30 % de capacité en plus que le plus petit. Sa perte coûterait cher "
                     "en reconstruction, et les petits nœuds se rempliront en premier."))

    # --- PG par OSD ---
    pg = status.get("pgmap", {}).get("num_pgs", 0)
    rep = sum((p.get("size") or 3) * (p.get("pg_num") or 0) for p in pools)
    if osds and rep:
        per = rep / len(osds)
        if per > 250:
            out.append(F("warn", f"{per:.0f} PG par OSD", "Au-delà de ~250, la mémoire et le CPU des OSD souffrent. Réduis pg_num ou laisse l'autoscaler faire."))
        elif per < 30 and pg:
            out.append(F("info", f"{per:.0f} PG par OSD", "Peu de PG : répartition des données moins fine. L'autoscaler corrige si une taille cible est donnée."))

    # --- réseaux ---
    pub, clu = networks
    if pub and (not clu or clu == pub):
        out.append(F("info", "Réseau public et réseau cluster confondus",
                     "La réplication et le trafic des VM partagent le même lien. Un réseau cluster dédié (≥ 10 Gbit/s) "
                     "améliore les performances de reconstruction.", link="#/deploiement"))

    # --- mémoire ---
    for h, lst in hs.items():
        total = memory.get(h, 0)
        if total and lst:
            need = len(lst) * 4 * GIB + 2 * GIB
            if need > 0.6 * total:
                out.append(F("warn", f"{h} : RAM juste pour {len(lst)} OSD",
                             f"Chaque OSD vise 4 Gio par défaut (osd_memory_target). {len(lst)} OSD ≈ {need / GIB:.0f} Gio "
                             f"sur {total / GIB:.0f} Gio, sans compter les VM."))

    if not out:
        out.append(F("ok", "Aucun problème de configuration détecté", "Les règles vérifiées sont toutes respectées."))
    order = {"crit": 0, "warn": 1, "info": 2, "ok": 3}
    return sorted(out, key=lambda f: order[f["sev"]])


# ---------- base de connaissances des alertes ----------

KB = {
    "OSD_DOWN": ("Un ou plusieurs OSD sont arrêtés",
                 "Le service OSD ne répond plus : disque en panne, service planté, nœud éteint ou réseau coupé.",
                 ["Ouvre « Disques & OSD » et repère l'OSD down et son nœud.",
                  "Si le disque est en échec SMART : remplace-le (bouton Détruire, puis Créer un OSD).",
                  "Sinon redémarre l'OSD. S'il retombe, lis son journal : journalctl -u ceph-osd@<id> sur le nœud.",
                  "Après 10 minutes down, Ceph le passe out et recopie ses données ailleurs."], "#/disques"),
    "OSD_HOST_DOWN": ("Tous les OSD d'un nœud sont down", "Le nœud est sans doute éteint, isolé du réseau ou en maintenance.",
                      ["Vérifie le nœud dans Proxmox (état, réseau cluster).",
                       "Pour une maintenance prévue, utilise « Maintenance › Mettre en maintenance » : noout évite un rebalance inutile."], "#/maintenance"),
    "OSD_NEARFULL": ("Des OSD dépassent 85 % de remplissage", "Ceph prévient avant de bloquer.",
                     ["Ajoute des OSD ou supprime des données.", "Vérifie le déséquilibre dans la vue CRUSH : l'équilibreur peut aider."], "#/crush"),
    "OSD_BACKFILLFULL": ("Des OSD dépassent 90 %", "Ceph refuse de recopier des données vers eux : les reconstructions bloquent.",
                         ["Urgent : libère de la place ou ajoute de la capacité."], "#/crush"),
    "OSD_FULL": ("Des OSD sont pleins (95 %)", "Les écritures sont bloquées sur le cluster.",
                 ["Urgence : supprime des données (snapshots, VM inutiles) ou ajoute des OSD immédiatement."], "#/pools"),
    "POOL_NEARFULL": ("Un pool approche de son quota ou de sa capacité", "Les écritures seront bloquées une fois la limite atteinte.",
                      ["Augmente le quota ou la capacité, ou nettoie le pool."], "#/pools"),
    "PG_DEGRADED": ("Des PG ont moins de copies que prévu", "Une copie manque (OSD down ou out). Les données restent lisibles mais la redondance baisse.",
                    ["Normal juste après une panne : Ceph reconstruit seul.",
                     "Si ça dure : regarde quel OSD est down et pourquoi."], "#/disques"),
    "PG_AVAILABILITY": ("Des PG sont inactives : I/O bloquées", "Pas assez de copies disponibles (moins que min_size) ou PG coincées en peering.",
                        ["Critique : remets en ligne les OSD down au plus vite.",
                         "Vérifie que min_size n'est pas égal à size."], "#/disques"),
    "PG_DAMAGED": ("Des PG sont incohérentes", "Un scrub a trouvé des copies différentes d'un même objet.",
                   ["Identifie la PG : ceph health detail.", "Lance « ceph pg repair <pgid> » après avoir vérifié le disque en cause (SMART)."], None),
    "OBJECT_UNFOUND": ("Objets introuvables", "Ceph connaît des objets dont aucune copie à jour n'est disponible.",
                       ["Ne marque rien comme perdu tout de suite : essaie d'abord de rallumer tous les OSD."], "#/disques"),
    "MON_DOWN": ("Un moniteur est arrêté", "Le quorum tient tant que la majorité des MON répond.",
                 ["Redémarre le MON sur son nœud ; vérifie l'espace disque de /var/lib/ceph."], "#/maintenance"),
    "MON_CLOCK_SKEW": ("Horloges désynchronisées entre moniteurs", "Un écart de plus de 50 ms perturbe le quorum.",
                       ["Vérifie chrony sur chaque nœud : chronyc tracking."], None),
    "MON_DISK_LOW": ("Peu d'espace disque pour un moniteur", "La base du MON grossit. En dessous de 5 %, il s'arrête.",
                     ["Libère de la place sur la partition système du nœud."], None),
    "SLOW_OPS": ("Requêtes lentes", "Des opérations attendent plus de 30 s : disque saturé ou malade, réseau, ou backfill trop agressif.",
                 ["Repère l'OSD en cause (ceph health detail) et son disque.", "Vérifie le réseau cluster (MTU, pertes)."], "#/disques"),
    "OSDMAP_FLAGS": ("Des flags sont posés sur le cluster", "noout, norebalance… modifient le comportement normal de Ceph.",
                     ["Si aucune maintenance n'est en cours, retire-les dans « Maintenance »."], "#/maintenance"),
    "OSD_FLAGS": ("Des flags sont posés sur certains OSD", "Ces OSD ne suivent pas le comportement normal.", ["Retire-les une fois la maintenance terminée."], "#/maintenance"),
    "POOL_NO_REDUNDANCY": ("Pool sans redondance", "Un pool a size=1 : la moindre panne perd des données.", ["Passe le pool à size=3."], "#/pools"),
    "POOL_TOO_FEW_PGS": ("Pool avec trop peu de PG", "Données mal réparties.", ["Active l'autoscaler ou augmente pg_num."], "#/pools"),
    "POOL_TOO_MANY_PGS": ("Pool avec trop de PG", "Surcharge mémoire des OSD.", ["Active l'autoscaler."], "#/pools"),
    "TOO_FEW_OSDS": ("Pas assez d'OSD", "Moins d'OSD que la taille d'un pool.", ["Ajoute des OSD."], "#/disques"),
    "RECENT_CRASH": ("Un démon Ceph a planté récemment", "Le rapport est gardé deux semaines.",
                     ["Liste : ceph crash ls ; détail : ceph crash info <id>.", "Une fois traité : ceph crash archive-all."], None),
    "BLUESTORE_SPILLOVER": ("La DB BlueStore déborde sur le disque lent", "La partition DB/WAL est trop petite : performances dégradées.",
                            ["Prévois une DB plus grande (~4 % de la taille de l'OSD) à la prochaine recréation de l'OSD."], "#/disques"),
    "PG_NOT_SCRUBBED": ("Des PG n'ont pas été vérifiées à temps", "Le scrub quotidien prend du retard.", ["Vérifie le flag noscrub et la charge des disques."], "#/maintenance"),
    "PG_NOT_DEEP_SCRUBBED": ("Deep-scrub en retard", "La vérification hebdomadaire complète prend du retard.", ["Vérifie le flag nodeep-scrub ; étale la charge."], "#/maintenance"),
    "MGR_DOWN": ("Aucun manager actif", "Statistiques et modules (dashboard, balancer) arrêtés.", ["Redémarre un MGR ou crée-en un second."], None),
    "DEVICE_HEALTH": ("Un disque risque de tomber en panne", "Les métriques SMART annoncent une panne probable.", ["Prévois son remplacement."], "#/disques"),
    "AUTH_INSECURE_GLOBAL_ID_RECLAIM_ALLOWED": ("Faille de sécurité CVE-2021-20288 non fermée", "Des clients non à jour peuvent réutiliser un identifiant.",
                                                ["Une fois tous les clients à jour : ceph config set mon auth_allow_insecure_global_id_reclaim false"], None),
}


def explain_checks(checks: dict) -> list[dict]:
    out = []
    for code, c in (checks or {}).items():
        title, why, steps, link = KB.get(code, (code.replace("_", " ").capitalize(), "Alerte non répertoriée ici.",
                                                ["Lis le détail ci-dessous et la documentation Ceph pour ce code."], None))
        detail = [d.get("message", "") for d in c.get("detail", []) or []][:20]
        out.append({"code": code, "severity": c.get("severity", ""), "message": c.get("summary", {}).get("message", ""),
                    "title": title, "why": why, "steps": steps, "link": link, "detail": detail,
                    "muted": bool(c.get("muted"))})
    order = {"HEALTH_ERR": 0, "HEALTH_WARN": 1}
    return sorted(out, key=lambda x: order.get(x["severity"], 2))


def crush_view(tree: dict) -> dict:
    """Arbre CRUSH simplifié pour l'interface, avec statistiques."""
    def conv(n):
        if n.get("type") == "osd":
            return {"type": "osd", "id": n.get("id"), "name": n.get("name"), "status": n.get("status"),
                    "in": is_in(n), "class": n.get("device_class") or "?", "weight": round(float(n.get("crush_weight") or 0), 3),
                    "used": round(float(n.get("percent_used") or 0), 1)}
        kids = [conv(c) for c in n.get("children", []) or []]
        osds = [o for o in _leaves(kids)]
        return {"type": n.get("type"), "name": n.get("name"), "children": kids,
                "weight": round(sum(o["weight"] for o in osds), 3), "osds": len(osds),
                "up": sum(1 for o in osds if o["status"] == "up"),
                "used": round(statistics.mean([o["used"] for o in osds]), 1) if osds else 0}
    root = (tree or {}).get("root", tree) or {}
    roots = [conv(root)] if root.get("type") == "root" else [conv(c) for c in root.get("children", []) or []]
    return {"roots": roots}


def _leaves(nodes):
    for n in nodes:
        if n["type"] == "osd":
            yield n
        else:
            yield from _leaves(n["children"])


def mons_count(status: dict) -> int:
    mm = status.get("monmap", {})
    return mm.get("num_mons") or len(mm.get("mons", []) or [])


__all__ = ["advise", "explain_checks", "crush_view", "parse_rules", "mons_count", "walk"]
