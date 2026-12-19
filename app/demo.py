"""Données de démonstration, utilisées tant qu'aucun Proxmox n'est configuré."""

TB = 1000 ** 4

OVERVIEW = {
    "health": "HEALTH_WARN",
    "checks": [
        {"code": "OSD_DOWN", "severity": "HEALTH_WARN",
         "message": "osd.17 down sur pve3 (/dev/sdd) · SMART en échec, récupération en cours"},
        {"code": "POOL_NEAR_QUOTA", "severity": "HEALTH_WARN",
         "message": "pool vm-data à 78 % de son quota"},
    ],
    "bytes_used": int(29.4 * TB), "bytes_total": 48 * TB,
    "osd_total": 24, "osd_up": 23, "osd_in": 24,
    "pg_total": 1024, "pg_clean": 1019,
    "read_bps": 412 * 1000 ** 2, "write_bps": 188 * 1000 ** 2,
    "nodes": [
        {"name": "pve1", "online": True, "detail": "MON · MGR actif · 6/6 OSD"},
        {"name": "pve2", "online": True, "detail": "MON · MGR veille · 6/6 OSD"},
        {"name": "pve3", "online": False, "detail": "MON · MDS · 5/6 OSD"},
        {"name": "pve4", "online": True, "detail": "6/6 OSD"},
    ],
    "version": "Ceph Squid 19.2 · Proxmox VE 9",
}

def _hdd(dev, osd, ok=True):
    return {"dev": dev, "model": "Seagate Exos X18", "type": "HDD", "size": 8 * TB,
            "health": "PASSED" if ok else "FAILED · 184 secteurs",
            "usage": f"osd.{osd}", "failed": not ok}

DISKS = {
    n: [{"dev": "nvme0n1", "model": "Samsung PM9A3", "type": "NVME", "size": int(1.92 * TB),
         "health": "PASSED · 3 % usé", "usage": "DB/WAL × 6", "failed": False}]
    + [_hdd(d, osd, not (n == "pve3" and d == "sdd"))
       for d, osd in zip(["sda", "sdb", "sdc", "sdd", "sde", "sdf"], ids)]
    for n, ids in (("pve1", range(0, 6)), ("pve2", range(6, 12)),
                   ("pve3", [12, 13, 14, 17, 15, 16]), ("pve4", range(18, 24)))
}

POOLS = [
    {"name": "vm-data", "protection": "Réplica 3 / 2", "rule": "replicated_hdd", "pg": 512,
     "app": "rbd", "bytes_used": int(7.8 * TB), "percent": 78, "storage": "ceph-vm",
     "desc": "Disques des VM de production."},
    {"name": "vm-fast", "protection": "Réplica 3 / 2", "rule": "replicated_ssd", "pg": 128,
     "app": "rbd", "bytes_used": int(0.9 * TB), "percent": 45, "storage": "ceph-fast",
     "desc": "Bases de données et VM sensibles à la latence."},
    {"name": "backup-ec", "protection": "EC 4+2", "rule": "ec42_hdd", "pg": 256,
     "app": "rbd", "bytes_used": int(3.1 * TB), "percent": 30, "storage": "ceph-backup",
     "desc": "Sauvegardes, en erasure coding économe en place."},
    {"name": "cephfs_data", "protection": "Réplica 3 / 2", "rule": "replicated_hdd", "pg": 128,
     "app": "cephfs", "bytes_used": int(1.2 * TB), "percent": 12, "storage": "cephfs",
     "desc": "ISO, modèles de conteneurs et sauvegardes vzdump."},
]

NETWORK_NODES = [
    {"node": "lab1", "public": "vmbr1 · 10.10.0.21", "cluster": "bond0 · 10.20.0.21", "mtu": 9000, "ok": True, "test": "0,12 ms · jumbo OK"},
    {"node": "lab2", "public": "vmbr1 · 10.10.0.22", "cluster": "bond0 · 10.20.0.22", "mtu": 9000, "ok": True, "test": "0,14 ms · jumbo OK"},
    {"node": "lab3", "public": "vmbr1 · 10.10.0.23", "cluster": "bond0 · 10.20.0.23", "mtu": 1500, "ok": False, "test": "MTU différent sur bond0"},
]


# ---- données pour l'écriture, la CRUSH map et le diagnostic (démo) ----

def _tree():
    hosts_ = []
    for n, rows in DISKS.items():
        osds = []
        for r in rows:
            if not r["usage"].startswith("osd."):
                continue
            oid = int(r["usage"].split()[0].split(".")[1])
            down = r["failed"]
            osds.append({"type": "osd", "id": oid, "name": f"osd.{oid}", "status": "down" if down else "up",
                         "in": 0 if down else 1, "device_class": "hdd", "crush_weight": 7.277,
                         "percent_used": 0 if down else 55 + (oid * 7) % 20, "host": n})
        hosts_.append({"type": "host", "name": n, "children": osds})
    return {"root": {"type": "root", "name": "default", "children": hosts_}}


TREE = _tree()
STATUS = {"health": {"status": "HEALTH_WARN"}, "monmap": {"num_mons": 3},
          "pgmap": {"num_pgs": 1024, "pgs_by_state": [{"state_name": "active+clean", "count": 1019},
                                                      {"state_name": "active+undersized+degraded", "count": 5}]}}
FLAGS = [{"name": f, "value": 0} for f in ["noout", "norebalance", "norecover", "nobackfill", "noscrub",
                                           "nodeep-scrub", "noup", "nodown", "pause"]]
RULES = ["replicated_rule", "replicated_hdd", "replicated_ssd", "ec42_hdd"]
RAW_POOLS = [
    {"pool_name": "vm-data", "size": 3, "min_size": 2, "pg_num": 512, "crush_rule_name": "replicated_hdd", "pg_autoscale_mode": "on"},
    {"pool_name": "vm-fast", "size": 3, "min_size": 2, "pg_num": 128, "crush_rule_name": "replicated_ssd", "pg_autoscale_mode": "on"},
    {"pool_name": "backup-ec", "size": 6, "min_size": 5, "pg_num": 256, "crush_rule_name": "ec42_hdd", "pg_autoscale_mode": "on", "type": "erasure"},
    {"pool_name": "cephfs_data", "size": 2, "min_size": 1, "pg_num": 128, "crush_rule_name": "replicated_rule", "pg_autoscale_mode": "off"},
]
STORAGES = [{"storage": "ceph-vm", "type": "rbd", "pool": "vm-data"}, {"storage": "ceph-fast", "type": "rbd", "pool": "vm-fast"}]
CRUSH_TEXT = """# begin crush map
tunable choose_total_tries 50
# buckets
host pve1 { id -3  alg straw2  hash 0  item osd.0 weight 7.277 ... }
root default { id -1  alg straw2  hash 0  item pve1 weight 43.662 ... }

# rules
rule replicated_rule {
\tid 0
\ttype replicated
\tstep take default
\tstep chooseleaf firstn 0 type host
\tstep emit
}
rule replicated_hdd {
\tid 1
\ttype replicated
\tstep take default class hdd
\tstep chooseleaf firstn 0 type host
\tstep emit
}
rule replicated_ssd {
\tid 2
\ttype replicated
\tstep take default class ssd
\tstep chooseleaf firstn 0 type host
\tstep emit
}
rule ec42_hdd {
\tid 3
\ttype erasure
\tstep set_chooseleaf_tries 5
\tstep take default class hdd
\tstep chooseleaf indep 0 type host
\tstep emit
}
# end crush map
"""
LOG = [
    "2026-12-19T15:58:02 mon.pve1 [WRN] Health check failed: 1 osds down (OSD_DOWN)",
    "2026-12-19T15:58:02 mon.pve1 [WRN] Health check failed: Degraded data redundancy: 5 pgs degraded (PG_DEGRADED)",
    "2026-12-19T15:57:40 osd.17 [ERR] bluestore(/var/lib/ceph/osd/ceph-17) _read_bdev_label failed to read: (5) Input/output error",
    "2026-12-19T15:40:11 mgr.pve1 [INF] pgmap v18233: 1024 pgs: 1024 active+clean",
]


# ---- RADOS Gateway simulée ----
import secrets as _secrets

RGW_USERS = {
    "nextcloud": {"user_id": "nextcloud", "display_name": "Nextcloud", "email": "ops@example.org", "max_buckets": 1000, "suspended": 0,
                  "keys": [{"user": "nextcloud", "access_key": "NC7Q2X0D4N9F1EXAMPLE"}],
                  "stats": {"size_actual": 412 * 1000**3, "num_objects": 1_284_330},
                  "user_quota": {"enabled": True, "max_size": 1000 * 1000**3, "max_objects": -1}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}},
    "veeam": {"user_id": "veeam", "display_name": "Sauvegardes Veeam", "email": "", "max_buckets": 1000, "suspended": 0,
              "keys": [{"user": "veeam", "access_key": "VM3K8L2P0Q7R5EXAMPLE"}],
              "stats": {"size_actual": 2_310 * 1000**3, "num_objects": 88_412},
              "user_quota": {"enabled": False, "max_size": -1, "max_objects": -1}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}},
    "test-app": {"user_id": "test-app", "display_name": "Application de test", "email": "", "max_buckets": 10, "suspended": 1,
                 "keys": [], "stats": {"size_actual": 0, "num_objects": 0},
                 "user_quota": {"enabled": False, "max_size": -1, "max_objects": -1}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}},
}
RGW_BUCKETS = {
    "nextcloud-data": {"bucket": "nextcloud-data", "owner": "nextcloud", "pool": "default.rgw.buckets.data", "num_shards": 11,
                       "usage": {"rgw.main": {"size_actual": 412 * 1000**3, "num_objects": 1_284_330}}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}},
    "veeam-repo-01": {"bucket": "veeam-repo-01", "owner": "veeam", "pool": "default.rgw.buckets.data", "num_shards": 23,
                      "usage": {"rgw.main": {"size_actual": 2_310 * 1000**3, "num_objects": 88_412}}, "bucket_quota": {"enabled": True, "max_size": 3000 * 1000**3, "max_objects": -1}},
}


class DemoRGW:
    url = "http://pve1.lan:7480"

    async def test(self):
        return {"users": len(RGW_USERS), "buckets": len(RGW_BUCKETS)}

    async def users(self):
        from .rgw import clean_user
        return [clean_user(u) for u in RGW_USERS.values()]

    async def buckets(self):
        from .rgw import clean_bucket
        return [clean_bucket(b) for b in RGW_BUCKETS.values()]

    def _key(self, uid):
        return {"user": uid, "access_key": _secrets.token_hex(10).upper(), "secret_key": _secrets.token_urlsafe(30)}

    async def user_create(self, uid, display_name, email="", max_buckets=None):
        from .rgw import RGWError
        if uid in RGW_USERS:
            raise RGWError("Cet identifiant d'utilisateur existe déjà. (409 UserAlreadyExists)")
        k = self._key(uid)
        RGW_USERS[uid] = {"user_id": uid, "display_name": display_name, "email": email, "max_buckets": int(max_buckets or 1000),
                          "suspended": 0, "keys": [{"user": uid, "access_key": k["access_key"]}], "stats": {"size_actual": 0, "num_objects": 0},
                          "user_quota": {"enabled": False, "max_size": -1, "max_objects": -1}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}}
        return {**RGW_USERS[uid], "keys": [k]}

    async def user_suspend(self, uid, suspended):
        RGW_USERS[uid]["suspended"] = int(suspended)

    async def user_delete(self, uid, purge):
        RGW_USERS.pop(uid, None)
        for b in [b for b, v in RGW_BUCKETS.items() if v["owner"] == uid]:
            RGW_BUCKETS.pop(b)

    async def key_create(self, uid, access_key="", secret_key=""):
        k = self._key(uid)
        if access_key:
            k["access_key"] = access_key
        if secret_key:
            k["secret_key"] = secret_key
        RGW_USERS[uid]["keys"].append({"user": uid, "access_key": k["access_key"], "secret_key": k["secret_key"]})
        return [*RGW_USERS[uid]["keys"][:-1], k]

    async def user_info(self, uid):
        u = RGW_USERS[uid]
        return {**u, "keys": [{**k, "secret_key": k.get("secret_key") or "demo-" + k["access_key"].lower()} for k in u["keys"]]}

    async def user_modify(self, uid, display_name=None, email=None, max_buckets=None):
        u = RGW_USERS[uid]
        if display_name:
            u["display_name"] = display_name
        if email is not None:
            u["email"] = email
        if max_buckets not in (None, ""):
            u["max_buckets"] = int(max_buckets)

    async def bucket_create(self, owner, bucket, versioning):
        from .rgw import RGWError
        if bucket in RGW_BUCKETS:
            raise RGWError("Ce nom de bucket est déjà pris (les noms sont uniques sur toute la gateway). (409 BucketAlreadyExists)")
        RGW_BUCKETS[bucket] = {"bucket": bucket, "owner": owner, "id": "demo." + bucket, "pool": "default.rgw.buckets.data", "num_shards": 11,
                               "usage": {"rgw.main": {"size_actual": 0, "num_objects": 0}}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}}

    async def bucket_link(self, bucket, bucket_id, uid):
        RGW_BUCKETS[bucket]["owner"] = uid

    async def key_delete(self, uid, access_key):
        RGW_USERS[uid]["keys"] = [k for k in RGW_USERS[uid]["keys"] if k["access_key"] != access_key]

    async def quota(self, uid, qtype, enabled, max_size, max_objects, bucket=None):
        q = {"enabled": enabled, "max_size": max_size, "max_objects": max_objects}
        if bucket:
            RGW_BUCKETS[bucket]["bucket_quota"] = q
        else:
            RGW_USERS[uid]["user_quota" if qtype == "user" else "bucket_quota"] = q

    async def bucket_delete(self, bucket, purge):
        RGW_BUCKETS.pop(bucket, None)
