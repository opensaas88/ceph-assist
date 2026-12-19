"""Construction des plans de commandes (mode simulation : rien n'est exécuté)."""
import ipaddress
import re

NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$")
UNITS = {"o": 1, "b": 1,
         "ko": 1000, "mo": 1000**2, "go": 1000**3, "to": 1000**4, "po": 1000**5,          # décimal (comme l'affichage)
         "kb": 1000, "mb": 1000**2, "gb": 1000**3, "tb": 1000**4,
         "kio": 1024, "mio": 1024**2, "gio": 1024**3, "tio": 1024**4,                      # binaire
         "kib": 1024, "mib": 1024**2, "gib": 1024**3, "tib": 1024**4,
         "k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}                              # notation Ceph


def parse_size(text: str) -> int | None:
    m = re.fullmatch(r"\s*(\d+(?:[.,]\d+)?)\s*([a-zA-Z]*)\s*", text or "")
    if not m:
        return None
    unit = UNITS.get(m.group(2).lower() or "o")
    return None if unit is None else int(float(m.group(1).replace(",", ".")) * unit)


def network_plan(public: str, cluster: str) -> dict:
    errors = []
    nets = {}
    for label, val in (("public", public), ("cluster", cluster)):
        try:
            nets[label] = ipaddress.ip_network(val, strict=True)
        except ValueError:
            errors.append(f"Réseau {label} invalide : {val!r} (attendu : 10.10.0.0/24)")
    if not errors and nets["public"].overlaps(nets["cluster"]) and public != cluster:
        errors.append("Les réseaux public et cluster se chevauchent.")
    cmds = [
        "pveceph install --repository no-subscription",
        f"pveceph init \\\n  --network {public} \\\n  --cluster-network {cluster}",
    ]
    return {"ok": not errors, "errors": errors, "commands": cmds}


def pool_plan(name: str, protection: str, device_class: str, quota: str, add_storage: bool) -> dict:
    errors = []
    if not NAME_RE.match(name or ""):
        errors.append("Nom de pool invalide (lettres, chiffres, - _ . ; 63 caractères max).")
    if device_class not in ("hdd", "ssd", "nvme"):
        errors.append("Classe de disques inconnue.")
    qbytes = parse_size(quota) if quota else 0
    if qbytes is None:
        errors.append("Quota illisible (exemples : 4 To, 500 Go).")
    if protection == "ec42":
        cmd = (f"pveceph pool create {name} \\\n  --erasure-coding k=4,m=2,device-class={device_class} \\\n"
               f"  --pg_autoscale_mode on")
    else:
        cmd = (f"pveceph pool create {name} \\\n  --size 3 --min_size 2 \\\n"
               f"  --crush_rule replicated_{device_class} \\\n  --pg_autoscale_mode on")
    cmd += f" \\\n  --add_storages {1 if add_storage else 0}"
    cmds = [cmd]
    if qbytes:
        cmds.append(f"ceph osd pool set-quota {name} max_bytes {qbytes}")
    return {"ok": not errors, "errors": errors, "commands": cmds}


def osd_replace_plan(osd: int, node: str, dev: str, db_dev: str | None) -> dict:
    create = f"pveceph osd create /dev/{dev}" + (f" --db_dev /dev/{db_dev}" if db_dev else "")
    steps = [
        {"title": "Sortir l'OSD", "cmd": f"ceph osd out {osd}"},
        {"title": "Attendre la récupération", "cmd": "ceph -s  # jusqu'à active+clean"},
        {"title": "Détruire et nettoyer", "cmd": f"pveceph osd destroy {osd} --cleanup 1"},
        {"title": "Changer le disque", "cmd": f"# intervention physique sur {node}, /dev/{dev}"},
        {"title": "Recréer l'OSD", "cmd": create},
    ]
    return {"ok": True, "errors": [], "steps": steps}


def upgrade_plan(nodes: list[str], target: str) -> dict:
    per_node = [
        "Migrer les VM HA vers les autres nœuds",
        "ceph osd set noout && ceph osd set norebalance",
        "apt update && apt full-upgrade -y",
        "systemctl restart ceph-mon.target ceph-mgr.target ceph-osd.target",
        "attendre HEALTH_OK et PG active+clean",
        "ceph osd unset noout && ceph osd unset norebalance",
    ]
    return {"ok": True, "errors": [], "target": target,
            "nodes": [{"node": n, "steps": per_node} for n in nodes]}
