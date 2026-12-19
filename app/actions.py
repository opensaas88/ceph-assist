"""Actions d'écriture : chacune vérifie ses paramètres et l'état du cluster, puis
produit un plan (étapes, avertissements, niveau de risque) que l'interface montre
avant exécution."""
from __future__ import annotations

import ipaddress
import re

from . import demo
from .plans import NAME_RE, parse_size
from .pve import PVEClient

FLAGS = ["noout", "norebalance", "norecover", "nobackfill", "noscrub", "nodeep-scrub", "noup", "nodown", "pause"]
DEV_RE = re.compile(r"^[a-z][a-z0-9]{1,15}$")


class Invalid(ValueError):
    pass


def need(cond, msg):
    if not cond:
        raise Invalid(msg)


# ---------- accès aux données (réel ou démo) ----------

class Ctx:
    def __init__(self, client: PVEClient | None):
        self.c = client

    async def node(self) -> str:
        return await self.c.first_node() if self.c else "pve1"

    async def tree(self) -> dict:
        return await self.c.osd_tree() if self.c else demo.TREE

    async def status(self) -> dict:
        return await self.c.status() if self.c else demo.STATUS

    async def flags(self) -> set[str]:
        if not self.c:
            return {f["name"] for f in demo.FLAGS if f["value"]}
        return {f["name"] for f in await self.c.flags() if f.get("value")}

    async def pools(self) -> list[dict]:
        return await self.c.raw_pools() if self.c else demo.RAW_POOLS

    async def rules(self) -> list[str]:
        return await self.c.rules() if self.c else demo.RULES

    async def storages(self) -> list[dict]:
        return (await self.c.soft("/storage", []) or []) if self.c else demo.STORAGES

    async def disks(self, node: str) -> list[dict]:
        if self.c:
            return await self.c.disks(node)
        return demo.DISKS.get(node, [])

    async def images(self, storage: str) -> int:
        return await self.c.storage_images(storage) if self.c else 7


def walk(tree):
    stack = [(tree or {}).get("root", tree)]
    while stack:
        n = stack.pop()
        if isinstance(n, dict):
            yield n
            stack.extend(n.get("children", []) or [])


def hosts(tree) -> dict[str, list[dict]]:
    out = {}
    for n in walk(tree):
        if n.get("type") == "host":
            out[n["name"]] = [c for c in n.get("children", []) or [] if c.get("type") == "osd"]
    return out


def find_osd(tree, osd: int) -> tuple[str, dict]:
    for h, osds in hosts(tree).items():
        for o in osds:
            if int(o.get("id", -1)) == osd:
                return h, o
    raise Invalid(f"osd.{osd} introuvable dans la CRUSH map.")


def is_in(o: dict) -> bool:
    v = o.get("in")
    return bool(int(v)) if v is not None else o.get("reweight", 1) not in (0, "0")


def clean(st: dict) -> bool:
    pg = st.get("pgmap", {})
    total = pg.get("num_pgs", 0)
    ok = sum(s.get("count", 0) for s in pg.get("pgs_by_state", []) if s.get("state_name", "").startswith("active+clean"))
    return total == ok


def api(title, method, path, **params):
    return {"kind": "api", "title": title, "method": method, "path": path, "params": params}


def with_flags(steps: list[dict], wanted: list[str], current: set[str]) -> list[dict]:
    """Pose les flags manquants au début et ne retire que ceux qu'on a posés."""
    add = [f for f in wanted if f not in current]
    pre = [{"kind": "flag", "title": f"Poser le flag {f}", "flag": f, "value": True} for f in add]
    post = [{"kind": "flag", "title": f"Retirer le flag {f}", "flag": f, "value": False, "cleanup": True} for f in add]
    return pre + steps + post


def plan(name, title, steps, danger="moyen", warnings=None, confirm=None, notes=None):
    return {"name": name, "title": title, "steps": steps, "danger": danger,
            "warnings": warnings or [], "confirm": confirm, "notes": notes or []}


# ---------- pools ----------

async def pool_create(p: dict, ctx: Ctx) -> dict:
    name = str(p.get("name", "")).strip()
    need(NAME_RE.match(name), "Nom de pool invalide (lettres, chiffres, - _ . ; 63 caractères max).")
    pools = await ctx.pools()
    need(name not in {x.get("pool_name") for x in pools}, f"Le pool « {name} » existe déjà.")
    app = p.get("application", "rbd")
    need(app in ("rbd", "cephfs", "rgw"), "Application inconnue.")
    tree = await ctx.tree()
    nh = len(hosts(tree))
    node = await ctx.node()
    params = {"name": name, "application": app, "add_storages": bool(p.get("add_storage", True)),
              "pg_autoscale_mode": p.get("pg_autoscale", "on")}
    need(params["pg_autoscale_mode"] in ("on", "warn", "off"), "Mode d'autoscale inconnu.")
    warnings = []
    if p.get("target_size"):
        b = parse_size(str(p["target_size"]))
        need(b, "Taille cible illisible (ex. 2 To, 500 Go).")
        params["target_size"] = str(b)
    if p.get("protection", "rep") == "ec":
        k, m = int(p.get("k", 4)), int(p.get("m", 2))
        need(2 <= k <= 16 and 1 <= m <= 8, "k doit être entre 2 et 16, m entre 1 et 8.")
        ec = f"k={k},m={m}"
        if p.get("device_class"):
            need(re.match(r"^[a-z0-9_-]+$", p["device_class"]), "Classe de disques invalide.")
            ec += f",device-class={p['device_class']}"
        ec += ",failure-domain=" + ("host" if nh >= k + m else "osd")
        params["erasure-coding"] = ec
        params.pop("application")
        if nh < k + m:
            warnings.append(f"Seulement {nh} nœuds pour un EC {k}+{m} : le domaine de panne passe à « osd ». "
                            "La perte d'un seul nœud peut alors rendre le pool indisponible.")
        warnings.append("Proxmox crée aussi un pool répliqué « -metadata » pour ce pool EC.")
    else:
        size, min_size = int(p.get("size", 3)), int(p.get("min_size", 2))
        need(1 <= size <= 7 and 1 <= min_size <= size, "Réplicas : 1 ≤ min_size ≤ size ≤ 7.")
        rule = p.get("rule") or "replicated_rule"
        need(rule in await ctx.rules(), f"Règle CRUSH inconnue : {rule}")
        params.update(size=size, min_size=min_size, crush_rule=rule)
        if size < 3:
            warnings.append(f"size={size} : moins de 3 copies, le risque de perte de données augmente.")
        if min_size < 2:
            warnings.append("min_size=1 : Ceph accepte d'écrire avec une seule copie. Risque réel de perte de données.")
        if nh < size:
            warnings.append(f"Seulement {nh} nœuds pour {size} copies : les PG resteront dégradées (domaine de panne host).")
    return plan("pool_create", f"Créer le pool {name}",
                [api(f"Créer le pool {name}", "POST", f"/nodes/{node}/ceph/pool", **params)],
                "moyen", warnings,
                notes=["Quota : non exposé par l'API Proxmox. Si besoin : ceph osd pool set-quota "
                       f"{name} max_bytes <octets>"])


async def pool_update(p: dict, ctx: Ctx) -> dict:
    name = str(p.get("name", ""))
    cur = next((x for x in await ctx.pools() if x.get("pool_name") == name), None)
    need(cur, f"Pool « {name} » introuvable.")
    node = await ctx.node()
    params, warnings = {}, []
    if p.get("size") not in (None, ""):
        size = int(p["size"])
        need(1 <= size <= 7, "size entre 1 et 7.")
        if size != cur.get("size"):
            params["size"] = size
            if size < (cur.get("size") or 0):
                warnings.append(f"size {cur.get('size')} → {size} : moins de copies, moins de tolérance aux pannes.")
            else:
                warnings.append(f"size {cur.get('size')} → {size} : Ceph va créer les copies manquantes (trafic de réplication).")
    if p.get("min_size") not in (None, ""):
        ms = int(p["min_size"])
        need(ms >= 1, "min_size ≥ 1.")
        if ms != cur.get("min_size"):
            params["min_size"] = ms
        if ms < 2:
            warnings.append("min_size=1 : écritures acceptées avec une seule copie. Risque de perte de données.")
    size_final = params.get("size", cur.get("size") or 3)
    need(params.get("min_size", cur.get("min_size") or 1) <= size_final, "min_size ne peut pas dépasser size.")
    if p.get("rule") and p["rule"] != cur.get("crush_rule_name"):
        need(p["rule"] in await ctx.rules(), "Règle CRUSH inconnue.")
        params["crush_rule"] = p["rule"]
        warnings.append("Changer de règle CRUSH déplace les données du pool : trafic important pendant la migration.")
    if p.get("pg_autoscale") and p["pg_autoscale"] != cur.get("pg_autoscale_mode"):
        params["pg_autoscale_mode"] = p["pg_autoscale"]
    if p.get("pg_num") not in (None, "") and int(p["pg_num"]) != cur.get("pg_num"):
        n = int(p["pg_num"])
        need(n > 0 and n & (n - 1) == 0, "pg_num doit être une puissance de 2.")
        params["pg_num"] = n
        if params.get("pg_autoscale_mode", cur.get("pg_autoscale_mode")) == "on":
            warnings.append("L'autoscaler est actif : il risque de remettre pg_num à sa valeur.")
    if p.get("target_size") not in (None, ""):
        b = parse_size(str(p["target_size"]))
        need(b is not None, "Taille cible illisible.")
        params["target_size"] = str(b)
    need(params, "Aucun changement par rapport à la configuration actuelle.")
    return plan("pool_update", f"Modifier le pool {name}",
                [api(f"Appliquer {', '.join(params)}", "PUT", f"/nodes/{node}/ceph/pool/{name}", **params)],
                "moyen", warnings)


async def pool_delete(p: dict, ctx: Ctx) -> dict:
    name = str(p.get("name", ""))
    need(any(x.get("pool_name") == name for x in await ctx.pools()), f"Pool « {name} » introuvable.")
    need(not name.startswith("."), "Les pools système (.mgr…) ne se suppriment pas d'ici.")
    node = await ctx.node()
    stor = [s.get("storage") for s in await ctx.storages() if s.get("type") == "rbd" and s.get("pool", "rbd") == name]
    warnings = [f"Toutes les données du pool « {name} » seront détruites définitivement."]
    for s in stor:
        n = await ctx.images(s)
        if n:
            warnings.append(f"Le stockage Proxmox « {s} » contient {n} disque(s) de VM ou conteneur : ils seront perdus.")
    return plan("pool_delete", f"Supprimer le pool {name}",
                [api(f"Supprimer le pool {name}", "DELETE", f"/nodes/{node}/ceph/pool/{name}",
                     remove_storages=bool(p.get("remove_storage", True)))],
                "élevé", warnings, confirm=name)


# ---------- OSD ----------

async def _osd(p, ctx):
    osd = int(p.get("osd", -1))
    tree = await ctx.tree()
    host, o = find_osd(tree, osd)
    return osd, host, o, tree


async def osd_out(p, ctx):
    osd, host, o, _ = await _osd(p, ctx)
    need(is_in(o), f"osd.{osd} est déjà out.")
    w = ["Ceph va déplacer les données de cet OSD vers les autres (rebalance)."]
    if not clean(await ctx.status()):
        w.append("Des PG ne sont pas active+clean : sortir un OSD maintenant augmente le risque.")
    return plan("osd_out", f"Sortir osd.{osd} (out)", [api(f"osd.{osd} out", "POST", f"/nodes/{host}/ceph/osd/{osd}/out")], "moyen", w)


async def osd_in(p, ctx):
    osd, host, o, _ = await _osd(p, ctx)
    need(not is_in(o), f"osd.{osd} est déjà in.")
    return plan("osd_in", f"Remettre osd.{osd} (in)", [api(f"osd.{osd} in", "POST", f"/nodes/{host}/ceph/osd/{osd}/in")], "faible",
                ["Ceph va replacer des données sur cet OSD."])


async def osd_scrub(p, ctx):
    osd, host, _, _ = await _osd(p, ctx)
    deep = bool(p.get("deep"))
    return plan("osd_scrub", f"{'Deep-scrub' if deep else 'Scrub'} de osd.{osd}",
                [api("Lancer le scrub", "POST", f"/nodes/{host}/ceph/osd/{osd}/scrub", deep=deep)], "faible",
                ["Un deep-scrub lit toutes les données de l'OSD : charge disque pendant plusieurs heures."] if deep else [])


async def osd_restart(p, ctx):
    osd, host, _, _ = await _osd(p, ctx)
    steps = [api(f"Redémarrer osd.{osd}", "POST", f"/nodes/{host}/ceph/restart", service=f"osd.{osd}"),
             {"kind": "wait_health", "title": "Attendre le retour à active+clean", "timeout": 900}]
    return plan("osd_restart", f"Redémarrer osd.{osd}", with_flags(steps, ["noout"], await ctx.flags()), "faible")


async def osd_create(p, ctx):
    node, dev = str(p.get("node", "")), str(p.get("dev", ""))
    need(DEV_RE.match(dev), "Disque invalide.")
    disks = {d["dev"]: d for d in await ctx.disks(node)}
    need(dev in disks, f"/dev/{dev} introuvable sur {node}.")
    need(disks[dev]["usage"] == "libre", f"/dev/{dev} est déjà utilisé ({disks[dev]['usage']}).")
    params = {"dev": f"/dev/{dev}"}
    w = [f"/dev/{dev} sur {node} sera entièrement effacé."]
    if p.get("db_dev"):
        db = str(p["db_dev"])
        need(DEV_RE.match(db) and db in disks and db != dev, "Disque DB/WAL invalide.")
        params["db_dev"] = f"/dev/{db}"
        w.append(f"Une partie de /dev/{db} servira de DB/WAL : si ce disque tombe, tous les OSD qui l'utilisent tombent.")
    if p.get("device_class"):
        need(re.match(r"^[a-z0-9_-]+$", p["device_class"]), "Classe de disques invalide.")
        params["crush-device-class"] = p["device_class"]
    return plan("osd_create", f"Créer un OSD sur {node}:/dev/{dev}",
                [api(f"Créer l'OSD sur /dev/{dev}", "POST", f"/nodes/{node}/ceph/osd", **params)], "élevé", w, confirm=dev)


async def osd_destroy(p, ctx):
    osd, host, o, _ = await _osd(p, ctx)
    steps, w = [], [f"osd.{osd} sera supprimé définitivement de {host}."]
    if is_in(o):
        if not clean(await ctx.status()):
            w.append("Des PG ne sont pas active+clean : attends HEALTH_OK avant de détruire un OSD.")
        steps += [api(f"osd.{osd} out", "POST", f"/nodes/{host}/ceph/osd/{osd}/out"),
                  {"kind": "wait_health", "title": "Attendre la fin du rebalance", "timeout": 6 * 3600}]
        w.append("L'OSD est encore in : Ceph Assist le sort d'abord et attend que ses données soient recopiées ailleurs.")
    if o.get("status") == "up":
        steps += [api(f"Arrêter osd.{osd}", "POST", f"/nodes/{host}/ceph/stop", service=f"osd.{osd}"),
                  {"kind": "wait_osd", "title": f"Attendre osd.{osd} down", "osd": osd, "state": "down"}]
    steps.append(api(f"Détruire osd.{osd}", "DELETE", f"/nodes/{host}/ceph/osd/{osd}", cleanup=bool(p.get("cleanup", True))))
    return plan("osd_destroy", f"Détruire osd.{osd}", steps, "élevé", w, confirm=f"osd.{osd}")


# ---------- flags, maintenance, services ----------

async def flag_set(p, ctx):
    f, v = p.get("flag"), bool(p.get("value"))
    need(f in FLAGS, "Flag inconnu.")
    w = []
    if v and f in ("pause", "noup", "nodown"):
        w.append(f"Le flag {f} perturbe fortement le cluster : à n'utiliser qu'en connaissance de cause.")
    if v and f in ("norecover", "nobackfill", "norebalance"):
        w.append("Tant que ce flag est posé, Ceph ne répare plus les données dégradées.")
    return plan("flag_set", f"{'Poser' if v else 'Retirer'} le flag {f}",
                [{"kind": "flag", "title": f"{'Poser' if v else 'Retirer'} {f}", "flag": f, "value": v}],
                "moyen" if v else "faible", w)


async def node_maintenance(p, ctx):
    node = str(p.get("node", ""))
    need(node in hosts(await ctx.tree()) or node in (await ctx.c.online_nodes() if ctx.c else demo.DISKS),
         "Nœud inconnu.")
    w = []
    if not clean(await ctx.status()):
        w.append("Le cluster n'est pas sain : la maintenance d'un nœud maintenant réduit encore la redondance.")
    steps = [{"kind": "pause", "title": f"Maintenance de {node}",
              "message": f"Fais ta maintenance sur {node} (mises à jour, redémarrage, changement de pièce). "
                         "Pense à migrer les VM avant. Clique sur « Continuer » quand le nœud est revenu."},
             {"kind": "wait_health", "title": f"Attendre {node} en ligne et les PG active+clean", "node": node, "timeout": 3600}]
    return plan("node_maintenance", f"Maintenance du nœud {node}",
                with_flags(steps, ["noout", "norebalance"], await ctx.flags()), "moyen", w,
                notes=["noout empêche Ceph de sortir les OSD du nœud pendant son absence : pas de rebalance inutile."])


async def rolling_restart(p, ctx):
    tree = await ctx.tree()
    hs = hosts(tree)
    sel = p.get("nodes") or sorted(hs)
    need(all(n in hs for n in sel), "Nœud inconnu.")
    with_mon = bool(p.get("include_mon"))
    steps = []
    for n in sel:
        if with_mon:
            steps += [api(f"Redémarrer le MON de {n}", "POST", f"/nodes/{n}/ceph/restart", service=f"mon.{n}"),
                      {"kind": "wait_health", "title": "Attendre la santé", "timeout": 900}]
        for o in sorted(hs[n], key=lambda o: int(o["id"])):
            steps += [api(f"Redémarrer osd.{o['id']} ({n})", "POST", f"/nodes/{n}/ceph/restart", service=f"osd.{o['id']}"),
                      {"kind": "wait_health", "title": f"Attendre la santé après osd.{o['id']}", "timeout": 900}]
    need(steps, "Rien à redémarrer.")
    w = [] if clean(await ctx.status()) else ["Le cluster n'est pas sain : corrige d'abord les PG dégradées."]
    return plan("rolling_restart", f"Redémarrage progressif ({', '.join(sel)})",
                with_flags(steps, ["noout"], await ctx.flags()), "moyen", w,
                notes=["Un service à la fois, avec attente du retour à active+clean entre chaque. "
                       "La tâche s'arrête au premier problème."])


async def ceph_init(p, ctx):
    pub, clu = str(p.get("network", "")).strip(), str(p.get("cluster_network", "")).strip()
    for v in (pub, clu or pub):
        try:
            ipaddress.ip_network(v, strict=True)
        except ValueError:
            raise Invalid(f"Réseau invalide : {v!r} (ex. 10.10.0.0/24)")
    mons = p.get("mon_nodes") or []
    need(len(mons) >= 1, "Choisis au moins un nœud pour les moniteurs (3 recommandés).")
    if ctx.c:
        try:
            await ctx.c.status()
            raise Invalid("Ceph est déjà initialisé sur ce cluster.")
        except Invalid:
            raise
        except Exception:  # noqa: BLE001 — statut indisponible = pas encore initialisé
            pass
    first = mons[0]
    steps = [api("Initialiser la configuration Ceph", "POST", f"/nodes/{first}/ceph/init",
                 network=pub, **({"cluster-network": clu} if clu else {}))]
    for n in mons:
        steps.append(api(f"Créer le moniteur sur {n}", "POST", f"/nodes/{n}/ceph/mon/{n}"))
    for n in mons[:2]:
        steps.append(api(f"Créer le manager sur {n}", "POST", f"/nodes/{n}/ceph/mgr/{n}"))
    w = [] if len(mons) >= 3 else [f"{len(mons)} moniteur(s) : 3 sont recommandés pour garder le quorum si un nœud tombe."]
    return plan("ceph_init", "Initialiser Ceph", steps, "moyen", w,
                notes=["Prérequis : paquets Ceph installés sur chaque nœud (assistant Ceph de Proxmox ou « pveceph install »)."])


ACTIONS = {f.__name__: f for f in (pool_create, pool_update, pool_delete, osd_out, osd_in, osd_scrub, osd_restart,
                                   osd_create, osd_destroy, flag_set, node_maintenance, rolling_restart, ceph_init)}


async def build(name: str, params: dict, client: PVEClient | None) -> dict:
    need(name in ACTIONS, "Action inconnue.")
    try:
        return await ACTIONS[name](params, Ctx(client))
    except (TypeError, ValueError) as e:
        if isinstance(e, Invalid):
            raise
        raise Invalid(f"Paramètre invalide : {e}")
