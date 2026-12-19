"""File de tâches : exécute une action étape par étape, avec journal, attente de santé et annulation."""
from __future__ import annotations

import asyncio
import json
import time
import uuid

from . import store
from .pve import PVEClient, PVEError

JOBS: dict[str, dict] = {}      # id -> tâche (vue sérialisable)
BUSY: dict[str, str] = {}       # cluster_id -> id de la tâche en cours
_CONTINUE: dict[str, asyncio.Event] = {}
_CANCEL: set[str] = set()
_TASKS: set[asyncio.Task] = set()
MAX_KEEP = 100


class Busy(Exception):
    pass


def _file():
    return store.DATA / "jobs.json"


def load_history() -> None:
    try:
        for j in json.loads(_file().read_text()):
            if j["status"] in ("en_cours", "en_attente"):
                j["status"] = "interrompue"
                j["log"].append("Tâche interrompue par un redémarrage de Ceph Assist.")
            JOBS[j["id"]] = j
    except (FileNotFoundError, ValueError, KeyError):
        pass


def _persist() -> None:
    try:
        store.DATA.mkdir(parents=True, exist_ok=True)
        keep = sorted(JOBS.values(), key=lambda j: j["created"])[-MAX_KEEP:]
        _file().write_text(json.dumps(keep, ensure_ascii=False))
    except OSError:
        pass


def audit(entry: dict) -> None:
    try:
        store.DATA.mkdir(parents=True, exist_ok=True)
        with open(store.DATA / "audit.jsonl", "a") as f:
            f.write(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), **entry}, ensure_ascii=False) + "\n")
    except OSError:
        pass


def _log(job: dict, msg: str) -> None:
    job["log"].append(f"{time.strftime('%H:%M:%S')}  {msg}")


def create(cluster: dict, client: PVEClient | None, action: dict, params: dict) -> dict:
    cid = cluster["id"]
    running = BUSY.get(cid)
    if running and JOBS.get(running, {}).get("status") in ("en_cours", "en_attente"):
        raise Busy(f"Une tâche tourne déjà sur ce cluster : « {JOBS[running]['title']} ». Attends sa fin ou annule-la.")
    job = {
        "id": uuid.uuid4().hex[:10], "title": action["title"], "action": action["name"], "params": params,
        "cluster": cluster.get("name", cid), "cluster_id": cid, "simulated": client is None,
        "created": time.time(), "ended": None, "status": "en_cours", "waiting": None,
        "steps": [{"title": s["title"], "status": "attente", "cmd": describe(s)} for s in action["steps"]],
        "log": [],
    }
    JOBS[job["id"]] = job
    BUSY[cid] = job["id"]
    audit({"event": "start", "job": job["id"], "cluster": job["cluster"], "action": action["name"],
           "params": params, "simulated": job["simulated"]})
    t = asyncio.create_task(_run(job, client, action["steps"]))
    _TASKS.add(t)
    t.add_done_callback(_TASKS.discard)
    _persist()
    return job


def describe(s: dict) -> str:
    k = s["kind"]
    if k == "api":
        args = " ".join(f"{a}={(1 if v else 0) if isinstance(v, bool) else v}"
                        for a, v in (s.get("params") or {}).items() if v not in (None, ""))
        return f"{s['method']} {s['path']}" + (f"  {args}" if args else "")
    if k == "flag":
        return f"PUT /cluster/ceph/flags/{s['flag']}  value={1 if s['value'] else 0}"
    if k == "wait_health":
        return "attendre que toutes les PG soient active+clean" + (f" et que {s['node']} soit en ligne" if s.get("node") else "")
    if k == "wait_osd":
        return f"attendre que osd.{s['osd']} soit {s['state']}"
    if k == "pause":
        return "étape manuelle : " + s["message"]
    return k


def cancel(job_id: str) -> None:
    _CANCEL.add(job_id)
    ev = _CONTINUE.get(job_id)
    if ev:
        ev.set()


def proceed(job_id: str) -> None:
    ev = _CONTINUE.get(job_id)
    if ev:
        ev.set()


async def _run(job: dict, client: PVEClient | None, steps: list[dict]) -> None:
    try:
        for i, st in enumerate(steps):
            if job["id"] in _CANCEL:
                break
            job["steps"][i]["status"] = "en_cours"
            _log(job, f"▶ {st['title']}")
            try:
                await _exec(job, client, st)
            except asyncio.CancelledError:
                raise
            except _Cancelled:
                job["steps"][i]["status"] = "annulée"
                break
            except Exception as e:  # noqa: BLE001 — toute erreur arrête la tâche
                job["steps"][i]["status"] = "échec"
                _log(job, f"✗ {e}")
                job["status"] = "échec"
                left = [s["flag"] for s in steps[i + 1:] if s.get("cleanup")]
                if left:
                    _log(job, f"⚠ Flags laissés en place volontairement : {', '.join(left)}. "
                              "Retire-les dans Maintenance une fois le problème réglé.")
                return
            job["steps"][i]["status"] = "ok"
            _log(job, "✓ terminé")
        if job["id"] in _CANCEL:
            job["status"] = "annulée"
            _log(job, "Tâche annulée. Les étapes déjà faites ne sont pas défaites.")
            _CANCEL.discard(job["id"])  # le nettoyage ne doit pas être annulé lui-même
            for i, st in enumerate(steps):
                if job["steps"][i]["status"] in ("attente", "en_cours") and st.get("cleanup"):
                    _log(job, f"▶ Nettoyage : {st['title']}")
                    try:
                        await _exec(job, client, {**st})
                        job["steps"][i]["status"] = "ok"
                    except Exception as e:  # noqa: BLE001
                        job["steps"][i]["status"] = "échec"
                        _log(job, f"✗ {e}")
            for s in job["steps"]:
                if s["status"] in ("attente", "en_cours"):
                    s["status"] = "annulée"
        else:
            job["status"] = "réussie"
    finally:
        job["ended"] = time.time()
        job["waiting"] = None
        if BUSY.get(job["cluster_id"]) == job["id"]:
            BUSY.pop(job["cluster_id"], None)
        _CANCEL.discard(job["id"])
        _CONTINUE.pop(job["id"], None)
        audit({"event": "end", "job": job["id"], "cluster": job["cluster"], "status": job["status"]})
        _persist()


class _Cancelled(Exception):
    pass


async def _sleep(job: dict, seconds: float) -> None:
    end = time.time() + seconds
    while time.time() < end:
        if job["id"] in _CANCEL:
            raise _Cancelled()
        await asyncio.sleep(min(1, end - time.time()))


def _clean(st: dict) -> tuple[bool, str]:
    pg = st.get("pgmap", {})
    total = pg.get("num_pgs", 0)
    clean = sum(s.get("count", 0) for s in pg.get("pgs_by_state", [])
                if s.get("state_name", "").startswith("active+clean"))
    return total > 0 and clean == total, f"{clean}/{total} PG active+clean"


async def _exec(job: dict, client: PVEClient | None, st: dict) -> None:
    kind = st["kind"]

    if kind == "pause":
        ev = _CONTINUE.setdefault(job["id"], asyncio.Event())
        job["waiting"] = st["message"]
        job["status"] = "en_attente"
        _log(job, "⏸ " + st["message"])
        _persist()
        await ev.wait()
        job["waiting"] = None
        job["status"] = "en_cours"
        if job["id"] in _CANCEL:
            raise _Cancelled()
        _log(job, "Reprise demandée.")
        return

    if client is None:  # mode démo : on simule
        await _sleep(job, 1.2)
        _log(job, f"(simulation) {describe(st)}")
        return

    if kind == "api":
        res = await client.call(st["method"], st["path"], st.get("params"))
        if isinstance(res, str) and res.startswith("UPID:"):
            await _wait_task(job, client, res)
        elif res not in (None, ""):
            _log(job, f"réponse : {str(res)[:300]}")
        return

    if kind == "flag":
        await client.call("PUT", f"/cluster/ceph/flags/{st['flag']}", {"value": 1 if st["value"] else 0})
        _log(job, f"flag {st['flag']} {'posé' if st['value'] else 'retiré'}")
        return

    if kind == "wait_health":
        timeout = st.get("timeout", 1800)
        start, last = time.time(), 0.0
        while True:
            node_ok = True
            if st.get("node"):
                nodes = await client.get("/nodes")
                node_ok = any(n["node"] == st["node"] and n.get("status") == "online" for n in nodes)
            ok, msg = (False, "nœud hors ligne")
            if node_ok:
                try:
                    ok, msg = _clean(await client.status())
                except PVEError as e:
                    ok, msg = False, str(e)
            if ok:
                _log(job, f"santé retrouvée : {msg}")
                return
            if time.time() - last > 30:
                _log(job, f"en attente : {msg}")
                last = time.time()
            if time.time() - start > timeout:
                raise PVEError(f"Délai dépassé ({timeout // 60} min) : {msg}. La tâche s'arrête par sécurité.")
            await _sleep(job, 5)

    if kind == "wait_osd":
        start = time.time()
        while time.time() - start < st.get("timeout", 300):
            tree = await client.osd_tree()
            state = _osd_state(tree, st["osd"])
            if state == st["state"]:
                _log(job, f"osd.{st['osd']} est {state}")
                return
            await _sleep(job, 3)
        raise PVEError(f"osd.{st['osd']} n'est pas passé à l'état {st['state']} à temps.")

    raise PVEError(f"Étape inconnue : {kind}")


def _osd_state(tree, osd_id: int) -> str | None:
    stack = [(tree or {}).get("root", tree)]
    while stack:
        n = stack.pop()
        if not isinstance(n, dict):
            continue
        if n.get("type") == "osd" and int(n.get("id", -999)) == osd_id:
            return n.get("status")
        stack.extend(n.get("children", []) or [])
    return None


async def _wait_task(job: dict, client: PVEClient, upid: str) -> None:
    seen = 0
    start = time.time()
    _log(job, f"tâche Proxmox {upid.split(':')[5] if upid.count(':') > 5 else ''} lancée")
    while True:
        st, lines = await client.task(upid)
        for line in lines[seen:]:
            if line.strip():
                _log(job, "  " + line)
        seen = max(seen, len(lines))
        if st.get("status") == "stopped":
            code = st.get("exitstatus", "")
            if code == "OK" or code.startswith("WARNINGS"):
                return
            raise PVEError(f"La tâche Proxmox a échoué : {code}")
        if time.time() - start > 3600:
            raise PVEError("La tâche Proxmox dure depuis plus d'une heure, Ceph Assist arrête de la suivre.")
        await _sleep(job, 2)


def public(job: dict, full: bool = True) -> dict:
    out = {k: v for k, v in job.items() if k != "log" or full}
    if not full:
        out["last"] = job["log"][-1] if job["log"] else ""
    return out
