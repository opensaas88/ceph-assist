"""Faux Proxmox VE avec état, lecture et écriture, pour tester Ceph Assist."""
import time
import uuid
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import JSONResponse

app = FastAPI()
TOKEN = "PVEAPIToken=root@pam!ceph-assist=s3cr3t-0000-1111"
NODES = ["px1", "px2", "px3"]
OSDS = {i: {"host": NODES[i // 3], "status": "up", "in": 1, "dev": ["sda", "sdb", "sdc"][i % 3]} for i in range(9)}
OSDS[7]["status"] = "down"; OSDS[7]["in"] = 0
POOLS = {".mgr": {"size": 3, "min_size": 2, "pg_num": 1, "crush_rule_name": "replicated_rule", "pg_autoscale_mode": "on", "app": "mgr"},
         "vm-pool": {"size": 3, "min_size": 2, "pg_num": 128, "crush_rule_name": "replicated_rule", "pg_autoscale_mode": "on", "app": "rbd"}}
STORAGE = [{"storage": "ceph-vm", "type": "rbd", "pool": "vm-pool"}, {"storage": "local", "type": "dir"}]
FLAGS = {f: 0 for f in ["noout", "norebalance", "norecover", "nobackfill", "noscrub", "nodeep-scrub", "noup", "nodown", "pause"]}
TASKS = {}
CALLS = []


@app.middleware("http")
async def auth(request: Request, call_next):
    if request.headers.get("authorization") != TOKEN:
        return JSONResponse({"data": None}, status_code=401)
    if request.method != "GET":
        CALLS.append(f"{request.method} {request.url.path.replace('/api2/json', '')}")
    return await call_next(request)


def d(x): return {"data": x}


async def form(req: Request) -> dict:
    return dict(await req.form()) if req.method in ("POST", "PUT") else dict(req.query_params)


def task(node, kind, lines, ok=True):
    upid = f"UPID:{node}:0000ABCD:00000000:{int(time.time()):08X}:{kind}:x:root@pam!ceph-assist:"
    TASKS[upid] = {"start": time.time(), "lines": lines, "ok": ok}
    return upid


@app.get("/api2/json/version")
def version(): return d({"version": "9.1.2"})

@app.get("/api2/json/nodes")
def nodes(): return d([{"node": n, "status": "online"} for n in NODES])

@app.get("/api2/json/access/permissions")
def perms(): return d({"/": {"Sys.Audit": 1, "Sys.Modify": 1, "Datastore.Audit": 1, "Datastore.Allocate": 1}})

@app.get("/api2/json/cluster/ceph/status")
def status():
    bad = [i for i, o in OSDS.items() if o["status"] == "down" and o["in"]]
    deg = 9 * len(bad)
    checks = {}
    if any(o["status"] == "down" for o in OSDS.values()):
        n = sum(o["status"] == "down" for o in OSDS.values())
        checks["OSD_DOWN"] = {"severity": "HEALTH_WARN", "summary": {"message": f"{n} osds down"},
                              "detail": [{"message": f"osd.{i} (root=default,host={o['host']}) is down"} for i, o in OSDS.items() if o["status"] == "down"]}
    if any(FLAGS.values()):
        checks["OSDMAP_FLAGS"] = {"severity": "HEALTH_WARN", "summary": {"message": ",".join(f for f, v in FLAGS.items() if v) + " flag(s) set"}}
    states = [{"state_name": "active+clean", "count": 129 - deg}] + ([{"state_name": "active+undersized+degraded", "count": deg}] if deg else [])
    return d({"health": {"status": "HEALTH_WARN" if checks else "HEALTH_OK", "checks": checks}, "monmap": {"num_mons": 3},
              "osdmap": {"num_osds": len(OSDS), "num_up_osds": sum(o["status"] == "up" for o in OSDS.values()),
                         "num_in_osds": sum(o["in"] for o in OSDS.values())},
              "pgmap": {"num_pgs": 129, "bytes_used": 3_200_000_000_000, "bytes_total": 12_000_000_000_000,
                        "read_bytes_sec": 52_000_000, "write_bytes_sec": 9_000_000, "pgs_by_state": states}})

@app.get("/api2/json/cluster/ceph/flags")
def flags(): return d([{"name": f, "value": v, "description": ""} for f, v in FLAGS.items()])

@app.put("/api2/json/cluster/ceph/flags/{flag}")
async def setflag(flag: str, req: Request):
    FLAGS[flag] = int((await form(req))["value"]); return d(None)

@app.get("/api2/json/nodes/{node}/ceph/osd")
def osd(node: str):
    hosts = []
    for h in NODES:
        kids = [{"type": "osd", "id": i, "name": f"osd.{i}", "status": o["status"], "in": o["in"], "device_class": "hdd",
                 "crush_weight": 3.638, "percent_used": 0 if o["status"] == "down" else 20 + i * 3} for i, o in OSDS.items() if o["host"] == h]
        hosts.append({"type": "host", "name": h, "children": kids})
    return d({"root": {"type": "root", "name": "default", "children": hosts}})

@app.post("/api2/json/nodes/{node}/ceph/osd/{oid}/{op}")
def osdop(node: str, oid: int, op: str):
    if oid not in OSDS: raise HTTPException(500, f"osd.{oid} does not exist")
    if op == "out": OSDS[oid]["in"] = 0
    elif op == "in": OSDS[oid]["in"] = 1
    return d(None)

@app.post("/api2/json/nodes/{node}/ceph/{op}")
async def svc(node: str, op: str, req: Request):
    f = await form(req)
    if op in ("restart", "stop", "start"):
        s = f.get("service", "ceph.target")
        if s.startswith("osd."):
            OSDS[int(s[4:])]["status"] = "down" if op == "stop" else "up"
        return d(task(node, f"srv{op}", [f"{op} {s}", "TASK OK"]))
    if op == "osd":
        dev = f["dev"].replace("/dev/", "")
        nid = max(OSDS) + 1
        OSDS[nid] = {"host": node, "status": "up", "in": 1, "dev": dev}
        return d(task(node, "cephcreateosd", [f"create OSD on {f['dev']} (bluestore)", f"wiping block device {f['dev']}", "TASK OK"]))
    if op == "pool":
        if f["name"] in POOLS: raise HTTPException(500, "pool already exists")
        POOLS[f["name"]] = {"size": int(f.get("size", 3)), "min_size": int(f.get("min_size", 2)), "pg_num": 32,
                            "crush_rule_name": f.get("crush_rule", "replicated_rule"), "pg_autoscale_mode": f.get("pg_autoscale_mode", "on"), "app": f.get("application", "rbd")}
        if f.get("add_storages") == "1": STORAGE.append({"storage": f["name"], "type": "rbd", "pool": f["name"]})
        return d(task(node, "cephcreatepool", [f"pool {f['name']}: applying size = {f.get('size')}", "TASK OK"]))
    raise HTTPException(501, "not in fake")

@app.delete("/api2/json/nodes/{node}/ceph/osd/{oid}")
def osddel(node: str, oid: int):
    if OSDS.get(oid, {}).get("status") == "up":
        raise HTTPException(500, f"osd is still running")
    OSDS.pop(oid, None)
    return d(task(node, "cephdestroyosd", [f"destroy OSD osd.{oid}", "Remove osd.{oid} from the CRUSH map", "TASK OK"]))

@app.put("/api2/json/nodes/{node}/ceph/pool/{name}")
async def poolput(node: str, name: str, req: Request):
    f = await form(req)
    for k in ("size", "min_size", "pg_num"):
        if k in f: POOLS[name][k] = int(f[k])
    if "crush_rule" in f: POOLS[name]["crush_rule_name"] = f["crush_rule"]
    if "pg_autoscale_mode" in f: POOLS[name]["pg_autoscale_mode"] = f["pg_autoscale_mode"]
    return d(task(node, "cephsetpool", [f"pool {name}: set {', '.join(f)}", "TASK OK"]))

@app.delete("/api2/json/nodes/{node}/ceph/pool/{name}")
def pooldel(node: str, name: str, remove_storages: int = 0):
    POOLS.pop(name)
    if remove_storages:
        STORAGE[:] = [s for s in STORAGE if s.get("pool") != name]
    return d(task(node, "cephdestroypool", [f"destroy pool {name}", "TASK OK"]))

@app.get("/api2/json/nodes/{node}/tasks/{upid}/status")
def tstatus(node: str, upid: str):
    t = TASKS[upid]
    done = time.time() - t["start"] > 2
    return d({"status": "stopped" if done else "running", "exitstatus": ("OK" if t["ok"] else "command failed") if done else None})

@app.get("/api2/json/nodes/{node}/tasks/{upid}/log")
def tlog(node: str, upid: str, limit: int = 500):
    return d([{"n": i + 1, "t": l} for i, l in enumerate(TASKS[upid]["lines"])])

@app.get("/api2/json/nodes/{node}/ceph/{what}")
def ceph_get(node: str, what: str, limit: int = 100):
    if what == "mon": return d([{"name": n, "host": n} for n in NODES])
    if what == "mgr": return d([{"name": "px1", "host": "px1", "state": "active"}, {"name": "px2", "host": "px2", "state": "standby"}])
    if what == "mds": return d([])
    if what == "rules": return d([{"name": "replicated_rule"}])
    if what == "crush": return d("# begin crush map\nrule replicated_rule {\n\tid 0\n\ttype replicated\n\tstep take default\n\tstep chooseleaf firstn 0 type host\n\tstep emit\n}\n# end crush map\n")
    if what == "log": return d([{"n": 1, "t": "2026-12-19T16:00:00 mon.px1 [WRN] Health check failed: 1 osds down (OSD_DOWN)"},
                                {"n": 2, "t": "2026-12-19T16:00:05 osd.7 [ERR] heartbeat_check: no reply"}])
    if what == "config": return d("[global]\n public_network = 192.168.50.0/24\n cluster_network = 10.99.0.0/24\n")
    if what == "pool":
        return d([{"pool_name": n, "size": p["size"], "min_size": p["min_size"], "pg_num": p["pg_num"], "crush_rule_name": p["crush_rule_name"],
                   "pg_autoscale_mode": p["pg_autoscale_mode"], "bytes_used": 10**11, "percent_used": 0.1, "type": "replicated",
                   "application_metadata": {p["app"]: {}}} for n, p in POOLS.items()])
    raise HTTPException(501, "not in fake")

@app.get("/api2/json/nodes/{node}/disks/list")
def disks(node: str):
    rows = [{"devpath": "/dev/nvme0n1", "model": "KIOXIA CD6", "type": "nvme", "size": 1_600_000_000_000, "health": "PASSED", "used": "LVM"}]
    used = {o["dev"]: i for i, o in OSDS.items() if o["host"] == node}
    for dev in ["sda", "sdb", "sdc", "sdd"]:
        r = {"devpath": f"/dev/{dev}", "model": "WDC WUH721816", "type": "hdd", "size": 4_000_000_000_000, "health": "FAILED" if node == "px3" and dev == "sdb" else "PASSED"}
        if dev in used: r.update(osdid=used[dev], used="LVM")
        rows.append(r)
    return d(rows)

@app.get("/api2/json/storage")
def storage(): return d(STORAGE)

@app.get("/api2/json/nodes/{node}/storage/{sid}/content")
def content(node: str, sid: str): return d([{"volid": f"{sid}:vm-100-disk-0", "content": "images"}])

@app.get("/api2/json/nodes/{node}/status")
def nstatus(node: str): return d({"memory": {"total": 16 * 1024**3}})

@app.get("/api2/json/nodes/{node}/network")
def net(node: str):
    i = NODES.index(node) + 11
    return d([{"iface": "vmbr0", "cidr": f"192.168.50.{i}/24"}, {"iface": "bond1", "cidr": f"10.99.0.{i}/24", "mtu": 9000}])

@app.get("/calls")
def calls(): return CALLS
