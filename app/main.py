"""Ceph Assist — API et interface web."""
from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import asyncio
import re

from . import actions, advisor, demo, jobs, plans, store
from .rgw import ADMIN_CMD, BUCKET_RE, UID_RE, RGWClient, RGWError
from .pve import PVEClient, PVEError

VERSION = "0.6.1"
STATIC = Path(__file__).parent / "static"

app = FastAPI(title="Ceph Assist", version=VERSION)


@app.on_event("startup")
async def _startup():
    jobs.load_history()


# ---------- cluster actif ----------

def active() -> tuple[dict, PVEClient | None]:
    cfg = store.load()
    for c in cfg["clusters"]:
        if c["id"] == cfg["active"]:
            return c, PVEClient.from_cluster(c)
    return {"id": "demo", "name": "démo"}, None


async def live(call):
    try:
        return await call
    except PVEError as e:
        raise HTTPException(502, str(e))


@app.get("/api/info")
async def info():
    c, pve = active()
    return {"version": VERSION, "mode": "proxmox" if pve else "demo",
            "cluster": c["name"], "cluster_id": c["id"], "write": bool(c.get("write")) if pve else True,
            "busy": jobs.BUSY.get(c["id"])}


# ---------- gestion des clusters ----------

class ClusterIn(BaseModel):
    name: str = ""
    url: str
    token_id: str
    token_secret: str = ""
    verify_ssl: bool = True


def _clean(body: ClusterIn) -> ClusterIn:
    body.name = body.name.strip()
    body.url = body.url.strip().rstrip("/")
    body.token_id = body.token_id.strip()
    body.token_secret = body.token_secret.strip()
    return body


@app.get("/api/clusters")
async def list_clusters():
    cfg = store.load()
    return {"active": cfg["active"],
            "clusters": [store.public(c, cfg["active"]) for c in cfg["clusters"]]}


@app.post("/api/clusters/test")
async def test_cluster(body: ClusterIn):
    body = _clean(body)
    errors = [e for e in store.validate(body.name or "x", body.url, body.token_id, body.token_secret)]
    if errors:
        return {"ok": False, "errors": errors}
    try:
        res = await PVEClient(body.url, body.token_id, body.token_secret, body.verify_ssl).test()
    except PVEError as e:
        return {"ok": False, "errors": [str(e)]}
    return {"ok": True, "errors": [], **res}


@app.post("/api/clusters/{cid}/test")
async def test_saved(cid: str):
    cfg = store.load()
    c = next((c for c in cfg["clusters"] if c["id"] == cid), None)
    if not c:
        raise HTTPException(404, "Cluster inconnu")
    try:
        return {"ok": True, "errors": [], **await PVEClient.from_cluster(c).test()}
    except PVEError as e:
        return {"ok": False, "errors": [str(e)]}


@app.post("/api/clusters")
async def add_cluster(body: ClusterIn):
    body = _clean(body)
    errors = store.validate(body.name, body.url, body.token_id, body.token_secret)
    if errors:
        raise HTTPException(422, " ".join(errors))
    try:
        await PVEClient(body.url, body.token_id, body.token_secret, body.verify_ssl).test()
    except PVEError as e:
        raise HTTPException(422, f"Connexion impossible, rien n'a été enregistré. {e}")
    cfg = store.load()
    c = {"id": store.new_id(), "name": body.name, "url": body.url, "token_id": body.token_id,
         "token_secret": body.token_secret, "verify_ssl": body.verify_ssl}
    cfg["clusters"].append(c)
    cfg["active"] = c["id"]
    store.save(cfg)
    return store.public(c, cfg["active"])


@app.post("/api/clusters/{cid}/activate")
async def activate(cid: str):
    cfg = store.load()
    if cid != "demo" and not any(c["id"] == cid for c in cfg["clusters"]):
        raise HTTPException(404, "Cluster inconnu")
    cfg["active"] = cid
    store.save(cfg)
    return {"active": cid}


@app.delete("/api/clusters/{cid}")
async def delete_cluster(cid: str):
    cfg = store.load()
    before = len(cfg["clusters"])
    cfg["clusters"] = [c for c in cfg["clusters"] if c["id"] != cid]
    if len(cfg["clusters"]) == before:
        raise HTTPException(404, "Cluster inconnu")
    if cfg["active"] == cid:
        cfg["active"] = "demo"
    store.save(cfg)
    return {"deleted": cid}


# ---------- données ----------

@app.get("/api/overview")
async def overview():
    c, pve = active()
    return await live(pve.overview()) if pve else demo.OVERVIEW


@app.get("/api/nodes/{node}/disks")
async def disks(node: str):
    c, pve = active()
    if pve:
        return await live(pve.disks(node))
    if node not in demo.DISKS:
        raise HTTPException(404, "Nœud inconnu")
    return demo.DISKS[node]


@app.get("/api/pools")
async def pools():
    c, pve = active()
    if pve:
        return await live(pve.pools())
    raw = {p["pool_name"]: p for p in demo.RAW_POOLS}
    return [{**p, "size": raw[p["name"]]["size"], "min_size": raw[p["name"]]["min_size"],
             "autoscale": raw[p["name"]]["pg_autoscale_mode"], "type": raw[p["name"]].get("type", "replicated")}
            for p in demo.POOLS]


@app.get("/api/deploy/network")
async def deploy_network(public: str = "", cluster: str = ""):
    c, pve = active()
    if not pve:
        return {"public": public or "10.10.0.0/24", "cluster": cluster or "10.20.0.0/24",
                "configured": False, "nodes": demo.NETWORK_NODES}
    configured = False
    if not public and not cluster:
        public, cluster = await live(pve.ceph_networks())
        configured = bool(public)
        cluster = cluster or public
    rows = await live(pve.network_check(public, cluster)) if public else []
    return {"public": public, "cluster": cluster, "configured": configured, "nodes": rows}


class NetworkIn(BaseModel):
    public: str
    cluster: str


@app.post("/api/plan/network")
async def plan_network(body: NetworkIn):
    return plans.network_plan(body.public.strip(), body.cluster.strip())


class PoolIn(BaseModel):
    name: str
    protection: str = "rep3"
    device_class: str = "hdd"
    quota: str = ""
    add_storage: bool = True


@app.post("/api/plan/pool")
async def plan_pool(body: PoolIn):
    return plans.pool_plan(body.name.strip(), body.protection, body.device_class,
                           body.quota.strip(), body.add_storage)


@app.get("/api/plan/osd-replace/{osd}")
async def plan_osd(osd: int, node: str, dev: str, db_dev: str | None = None):
    return plans.osd_replace_plan(osd, node, dev, db_dev)


@app.get("/api/plan/upgrade")
async def plan_upgrade(target: str = "19.2.3"):
    ov = await overview()
    return plans.upgrade_plan([n["name"] for n in ov["nodes"]], target)


# ---------- mode écriture ----------

class WriteIn(BaseModel):
    enabled: bool


@app.post("/api/clusters/{cid}/write")
async def set_write(cid: str, body: WriteIn):
    cfg = store.load()
    c = next((c for c in cfg["clusters"] if c["id"] == cid), None)
    if not c:
        raise HTTPException(404, "Cluster inconnu")
    c["write"] = body.enabled
    store.save(cfg)
    jobs.audit({"event": "write_mode", "cluster": c["name"], "enabled": body.enabled})
    return store.public(c, cfg["active"])


WRITE_PRIVS = {"/": ["Sys.Audit", "Sys.Modify"], "/storage": ["Datastore.Audit", "Datastore.Allocate"]}


@app.get("/api/clusters/{cid}/permissions")
async def permissions(cid: str):
    cfg = store.load()
    c = next((c for c in cfg["clusters"] if c["id"] == cid), None)
    if not c:
        raise HTTPException(404, "Cluster inconnu")
    perms = await live(PVEClient.from_cluster(c).permissions())
    def has(path, priv):
        # un droit posé sur un chemin parent s'applique aux enfants si propagé : Proxmox renvoie déjà le résultat calculé
        return bool((perms.get(path) or {}).get(priv) or (perms.get("/") or {}).get(priv))
    missing = [f"{p} sur {path}" for path, ps in WRITE_PRIVS.items() for p in ps if not has(path, p)]
    return {"read_ok": has("/", "Sys.Audit"), "write_ok": not missing, "missing": missing}


# ---------- actions et tâches ----------

class ActionIn(BaseModel):
    params: dict = {}
    confirm: str = ""


async def _plan(name: str, params: dict):
    c, pve = active()
    try:
        return c, pve, await actions.build(name, params, pve)
    except actions.Invalid as e:
        raise HTTPException(422, str(e))
    except PVEError as e:
        raise HTTPException(502, str(e))


@app.post("/api/actions/{name}/preview")
async def preview(name: str, body: ActionIn):
    c, pve, p = await _plan(name, body.params)
    can, why = True, ""
    if pve and not c.get("write"):
        can, why = False, "Mode écriture désactivé pour ce cluster (écran Clusters)."
    elif jobs.BUSY.get(c["id"]):
        can, why = False, "Une autre tâche est en cours sur ce cluster."
    return {**p, "steps": [{"title": s["title"], "cmd": jobs.describe(s)} for s in p["steps"]],
            "can_run": can, "why": why, "simulated": pve is None}


@app.post("/api/actions/{name}/run")
async def run(name: str, body: ActionIn):
    c, pve, p = await _plan(name, body.params)
    if pve and not c.get("write"):
        raise HTTPException(403, "Mode écriture désactivé pour ce cluster.")
    if p["confirm"] and body.confirm.strip() != p["confirm"]:
        raise HTTPException(422, f"Confirmation incorrecte : tape exactement « {p['confirm']} ».")
    try:
        job = jobs.create(c, pve, p, body.params)
    except jobs.Busy as e:
        raise HTTPException(409, str(e))
    return jobs.public(job)


@app.get("/api/jobs")
async def list_jobs():
    c, _ = active()
    js = sorted((j for j in jobs.JOBS.values() if j["cluster_id"] == c["id"]), key=lambda j: -j["created"])
    return [jobs.public(j, full=False) for j in js[:50]]


@app.get("/api/jobs/{jid}")
async def get_job(jid: str):
    j = jobs.JOBS.get(jid)
    if not j:
        raise HTTPException(404, "Tâche inconnue")
    return jobs.public(j)


@app.post("/api/jobs/{jid}/cancel")
async def cancel_job(jid: str):
    if jid not in jobs.JOBS:
        raise HTTPException(404, "Tâche inconnue")
    jobs.cancel(jid)
    return {"ok": True}


@app.post("/api/jobs/{jid}/continue")
async def continue_job(jid: str):
    if jid not in jobs.JOBS:
        raise HTTPException(404, "Tâche inconnue")
    jobs.proceed(jid)
    return {"ok": True}


# ---------- CRUSH, conseiller, diagnostic ----------

async def _gather(pve):
    ctx = actions.Ctx(pve)
    tree, rules_txt, pools_raw, flags = await asyncio.gather(
        ctx.tree(), pve.crush_text() if pve else asyncio.sleep(0, demo.CRUSH_TEXT), ctx.pools(), ctx.flags())
    return tree, rules_txt, pools_raw, flags


@app.get("/api/crush")
async def crush():
    c, pve = active()
    try:
        tree, text, pools_raw, _ = await _gather(pve)
    except PVEError as e:
        raise HTTPException(502, str(e))
    rules = advisor.parse_rules(text)
    usage = {}
    for p in pools_raw:
        usage.setdefault(p.get("crush_rule_name"), []).append(p.get("pool_name"))
    for r in rules:
        r["pools"] = usage.get(r["name"], [])
    return {**advisor.crush_view(tree), "rules": rules, "text": text}


@app.get("/api/advisor")
async def advise():
    c, pve = active()
    try:
        tree, text, pools_raw, flags = await _gather(pve)
        status = await (pve.status() if pve else asyncio.sleep(0, demo.STATUS))
        mem = await (pve.node_memory() if pve else asyncio.sleep(0, {}))
        nets = await (pve.ceph_networks() if pve else asyncio.sleep(0, ("10.10.0.0/24", "10.20.0.0/24")))
    except PVEError as e:
        raise HTTPException(502, str(e))
    return advisor.advise(status, pools_raw, tree, flags, advisor.parse_rules(text), mem, nets, advisor.mons_count(status))


@app.get("/api/diagnostic")
async def diagnostic():
    c, pve = active()
    try:
        if pve:
            status, log, flags = await asyncio.gather(pve.status(), pve.ceph_log(300), pve.flags())
        else:
            status = {**demo.STATUS, "health": {"status": "HEALTH_WARN", "checks": {
                "OSD_DOWN": {"severity": "HEALTH_WARN", "summary": {"message": "1 osds down"},
                             "detail": [{"message": "osd.17 (root=default,host=pve3) is down"}]},
                "PG_DEGRADED": {"severity": "HEALTH_WARN", "summary": {"message": "Degraded data redundancy: 5 pgs degraded"},
                                "detail": [{"message": "pg 2.1f is active+undersized+degraded, acting [4,9]"}]}}}}
            log, flags = demo.LOG, demo.FLAGS
    except PVEError as e:
        raise HTTPException(502, str(e))
    return {"health": status.get("health", {}).get("status"),
            "checks": advisor.explain_checks(status.get("health", {}).get("checks")),
            "pgs": status.get("pgmap", {}).get("pgs_by_state", []),
            "flags": [f for f in flags if f.get("value")],
            "log": list(reversed(log or []))[:300] if pve else log}


@app.get("/api/flags")
async def flags():
    c, pve = active()
    if not pve:
        return demo.FLAGS
    return await live(pve.flags())


@app.get("/api/rules")
async def rules():
    c, pve = active()
    return await live(pve.rules()) if pve else demo.RULES


@app.get("/api/nodes/{node}/osds")
async def node_osds(node: str):
    c, pve = active()
    tree = await live(pve.osd_tree()) if pve else demo.TREE
    return [{"id": o.get("id"), "name": o.get("name"), "status": o.get("status"), "in": actions.is_in(o),
             "class": o.get("device_class"), "used": o.get("percent_used")}
            for o in actions.hosts(tree).get(node, [])]


# ---------- RADOS Gateway ----------

def _rgw(require_write: bool = False):
    c, pve = active()
    if not pve:
        return c, demo.DemoRGW()
    conf = c.get("rgw")
    if not conf:
        raise HTTPException(409, "La gateway n'est pas encore connectée pour ce cluster.")
    if require_write and not c.get("write"):
        raise HTTPException(403, "Mode écriture désactivé pour ce cluster (écran Clusters).")
    return c, RGWClient.from_conf(conf)


async def rgw_call(coro):
    try:
        return await coro
    except RGWError as e:
        raise HTTPException(502, str(e))


def _bytes(text) -> int:
    if text in (None, "", -1, "-1"):
        return -1
    b = plans.parse_size(str(text))
    if b is None:
        raise HTTPException(422, "Taille illisible (ex. 500 Go, 2 To).")
    return b


@app.get("/api/rgw/status")
async def rgw_status():
    c, pve = active()
    try:
        pools = await pve.raw_pools() if pve else [*demo.RAW_POOLS, *({"pool_name": n} for n in
                                                     (".rgw.root", "default.rgw.log", "default.rgw.buckets.data"))]
    except PVEError:
        pools = []
    detected = sorted(p.get("pool_name") for p in pools or [] if "rgw" in str(p.get("pool_name")))
    out = {"mode": "proxmox" if pve else "demo", "write": bool(c.get("write")) if pve else True,
           "pools": detected, "admin_cmd": ADMIN_CMD, "configured": False}
    conf = c.get("rgw") if pve else {"url": demo.DemoRGW.url, "access_key": "DEMO", "verify_ssl": True}
    if not conf:
        return out
    client = RGWClient.from_conf(conf) if pve else demo.DemoRGW()
    out.update(configured=True, url=conf["url"], access_key=conf["access_key"], verify_ssl=conf.get("verify_ssl", True))
    try:
        out.update(ok=True, **await client.test())
    except RGWError as e:
        out.update(ok=False, error=str(e))
    return out


class RgwConf(BaseModel):
    url: str
    access_key: str
    secret_key: str
    verify_ssl: bool = True
    region: str = "us-east-1"


@app.put("/api/rgw/config")
async def rgw_config(body: RgwConf):
    c, pve = active()
    if not pve:
        raise HTTPException(409, "En mode démo, la gateway est simulée : rien à connecter.")
    url = body.url.strip().rstrip("/")
    if not store.URL_RE.match(url):
        raise HTTPException(422, "URL invalide. Exemple : http://pve1.lan:7480")
    conf = {"url": url, "access_key": body.access_key.strip(), "secret_key": body.secret_key.strip(),
            "verify_ssl": body.verify_ssl, "region": body.region.strip() or "us-east-1"}
    if not conf["access_key"] or not conf["secret_key"]:
        raise HTTPException(422, "Clé d'accès et clé secrète obligatoires.")
    res = await rgw_call(RGWClient.from_conf(conf).test())
    cfg = store.load()
    for x in cfg["clusters"]:
        if x["id"] == c["id"]:
            x["rgw"] = conf
    store.save(cfg)
    jobs.audit({"event": "rgw_config", "cluster": c["name"], "url": url, "access_key": conf["access_key"]})
    return {"ok": True, **res}


@app.delete("/api/rgw/config")
async def rgw_forget():
    c, pve = active()
    cfg = store.load()
    for x in cfg["clusters"]:
        if x["id"] == c["id"]:
            x.pop("rgw", None)
    store.save(cfg)
    return {"ok": True}


@app.get("/api/rgw/users")
async def rgw_users():
    c, g = _rgw()
    return await rgw_call(g.users())


@app.get("/api/rgw/buckets")
async def rgw_buckets():
    c, g = _rgw()
    return await rgw_call(g.buckets())


class RgwUser(BaseModel):
    uid: str
    name: str
    email: str = ""
    max_buckets: int | None = None


@app.post("/api/rgw/users")
async def rgw_user_create(body: RgwUser):
    c, g = _rgw(True)
    if not UID_RE.match(body.uid):
        raise HTTPException(422, "Identifiant invalide (lettres, chiffres, _ . @ $ - ; 64 caractères max).")
    if not body.name.strip():
        raise HTTPException(422, "Le nom affiché est obligatoire.")
    res = await rgw_call(g.user_create(body.uid, body.name.strip(), body.email.strip(), body.max_buckets))
    jobs.audit({"event": "rgw_user_create", "cluster": c["name"], "uid": body.uid})
    keys = [{"access_key": k.get("access_key"), "secret_key": k.get("secret_key")} for k in (res or {}).get("keys", [])]
    return {"uid": body.uid, "keys": keys}


class Flag(BaseModel):
    value: bool


@app.post("/api/rgw/users/{uid}/suspend")
async def rgw_user_suspend(uid: str, body: Flag):
    c, g = _rgw(True)
    await rgw_call(g.user_suspend(uid, body.value))
    jobs.audit({"event": "rgw_user_suspend", "cluster": c["name"], "uid": uid, "suspended": body.value})
    return {"ok": True}


@app.delete("/api/rgw/users/{uid}")
async def rgw_user_delete(uid: str, confirm: str = "", purge: bool = True):
    c, g = _rgw(True)
    if confirm != uid:
        raise HTTPException(422, f"Confirmation incorrecte : tape exactement « {uid} ».")
    await rgw_call(g.user_delete(uid, purge))
    jobs.audit({"event": "rgw_user_delete", "cluster": c["name"], "uid": uid, "purge": purge})
    return {"ok": True}


class KeyIn(BaseModel):
    access_key: str = ""
    secret_key: str = ""


AK_RE = re.compile(r"^[A-Za-z0-9]{16,128}$")


@app.post("/api/rgw/users/{uid}/keys")
async def rgw_key_create(uid: str, body: KeyIn | None = None):
    c, g = _rgw(True)
    ak, sk = (body.access_key.strip(), body.secret_key.strip()) if body else ("", "")
    if ak and not AK_RE.match(ak):
        raise HTTPException(422, "Access key : 16 à 128 caractères, lettres et chiffres uniquement.")
    if sk and len(sk) < 16:
        raise HTTPException(422, "Secret key : 16 caractères minimum.")
    before = {k["access_key"] for u in await rgw_call(g.users()) if u["uid"] == uid for k in u["keys"]}
    if ak and ak in before:
        raise HTTPException(409, "Cette access key existe déjà pour cet utilisateur.")
    keys = await rgw_call(g.key_create(uid, ak, sk)) or []
    if ak:
        new = [k for k in keys if k.get("access_key") == ak and k.get("secret_key")]
    else:
        new = [k for k in keys if k.get("access_key") not in before and k.get("secret_key")]
        if len(new) != 1:  # ambigu : ne jamais renvoyer une autre clé que celle créée
            new = []
    jobs.audit({"event": "rgw_key_create", "cluster": c["name"], "uid": uid,
                "access_key": new[0]["access_key"] if new else None})
    if not new:
        raise HTTPException(502, "Clé créée mais non renvoyée par la gateway : consulte-la avec radosgw-admin user info.")
    return {"access_key": new[0]["access_key"], "secret_key": new[0]["secret_key"]}


@app.get("/api/rgw/users/{uid}/keys/{access}/secret")
async def rgw_key_reveal(uid: str, access: str):
    c, g = _rgw(True)
    info = await rgw_call(g.user_info(uid)) or {}
    k = next((k for k in info.get("keys", []) if k.get("access_key") == access), None)
    if not k or not k.get("secret_key"):
        raise HTTPException(404, "Clé introuvable, ou la gateway ne renvoie pas les secrets (cap users=read nécessaire).")
    jobs.audit({"event": "rgw_key_reveal", "cluster": c["name"], "uid": uid, "access_key": access})
    return {"access_key": access, "secret_key": k["secret_key"]}


class UserEdit(BaseModel):
    name: str = ""
    email: str | None = None
    max_buckets: int | None = None


@app.put("/api/rgw/users/{uid}")
async def rgw_user_edit(uid: str, body: UserEdit):
    c, g = _rgw(True)
    await rgw_call(g.user_modify(uid, body.name.strip() or None, body.email.strip() if body.email is not None else None, body.max_buckets))
    jobs.audit({"event": "rgw_user_edit", "cluster": c["name"], "uid": uid})
    return {"ok": True}


class BucketIn(BaseModel):
    name: str
    owner: str
    versioning: bool = False


@app.post("/api/rgw/buckets")
async def rgw_bucket_create(body: BucketIn):
    c, g = _rgw(True)
    name = body.name.strip()
    if not BUCKET_RE.match(name) or ".." in name or re.match(r"^\d+\.\d+\.\d+\.\d+$", name):
        raise HTTPException(422, "Nom de bucket invalide : 3 à 63 caractères, minuscules, chiffres, points et tirets, sans forme d'adresse IP.")
    if not UID_RE.match(body.owner):
        raise HTTPException(422, "Propriétaire invalide.")
    await rgw_call(g.bucket_create(body.owner, name, body.versioning))
    jobs.audit({"event": "rgw_bucket_create", "cluster": c["name"], "bucket": name, "owner": body.owner, "versioning": body.versioning})
    return {"ok": True, "name": name}


class OwnerIn(BaseModel):
    uid: str
    bucket_id: str = ""


@app.put("/api/rgw/buckets/{name}/owner")
async def rgw_bucket_owner(name: str, body: OwnerIn):
    c, g = _rgw(True)
    if not UID_RE.match(body.uid):
        raise HTTPException(422, "Utilisateur invalide.")
    await rgw_call(g.bucket_link(name, body.bucket_id, body.uid))
    jobs.audit({"event": "rgw_bucket_owner", "cluster": c["name"], "bucket": name, "uid": body.uid})
    return {"ok": True}


@app.delete("/api/rgw/users/{uid}/keys/{access}")
async def rgw_key_delete(uid: str, access: str):
    c, g = _rgw(True)
    await rgw_call(g.key_delete(uid, access))
    jobs.audit({"event": "rgw_key_delete", "cluster": c["name"], "uid": uid, "access_key": access})
    return {"ok": True}


class QuotaIn(BaseModel):
    type: str = "user"
    enabled: bool = True
    max_size: str = ""
    max_objects: int | None = None
    owner: str = ""


@app.put("/api/rgw/users/{uid}/quota")
async def rgw_user_quota(uid: str, body: QuotaIn):
    c, g = _rgw(True)
    if body.type not in ("user", "bucket"):
        raise HTTPException(422, "Type de quota inconnu.")
    size, objs = _bytes(body.max_size), body.max_objects if body.max_objects not in (None, 0) else -1
    await rgw_call(g.quota(uid, body.type, body.enabled, size, objs))
    jobs.audit({"event": "rgw_quota", "cluster": c["name"], "uid": uid, "type": body.type, "enabled": body.enabled,
                "max_size": size, "max_objects": objs})
    return {"ok": True}


@app.put("/api/rgw/buckets/{name}/quota")
async def rgw_bucket_quota(name: str, body: QuotaIn):
    c, g = _rgw(True)
    size, objs = _bytes(body.max_size), body.max_objects if body.max_objects not in (None, 0) else -1
    await rgw_call(g.quota(body.owner, "bucket", body.enabled, size, objs, bucket=name))
    jobs.audit({"event": "rgw_bucket_quota", "cluster": c["name"], "bucket": name, "enabled": body.enabled, "max_size": size})
    return {"ok": True}


@app.delete("/api/rgw/buckets/{name}")
async def rgw_bucket_delete(name: str, confirm: str = "", purge: bool = True):
    c, g = _rgw(True)
    if confirm != name:
        raise HTTPException(422, f"Confirmation incorrecte : tape exactement « {name} ».")
    await rgw_call(g.bucket_delete(name, purge))
    jobs.audit({"event": "rgw_bucket_delete", "cluster": c["name"], "bucket": name, "purge": purge})
    return {"ok": True}


app.mount("/static", StaticFiles(directory=STATIC), name="static")


NO_CACHE = {"Cache-Control": "no-cache"}


@app.middleware("http")
async def revalidate_static(request, call_next):
    # Le navigateur doit revérifier les scripts à chaque chargement :
    # sinon une mise à jour garde l'ancien app.js en cache.
    resp = await call_next(request)
    if request.url.path.startswith("/static/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/")
async def index():
    # ?v=<version> sur chaque fichier : une nouvelle version force un nouveau téléchargement.
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    html = re.sub(r'(/static/[\w.-]+\.(?:js|css))"', rf'\1?v={VERSION}"', html)
    return HTMLResponse(html, headers=NO_CACHE)
