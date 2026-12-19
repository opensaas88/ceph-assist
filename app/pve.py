"""Client Proxmox VE en lecture seule, authentifié par jeton API."""
from __future__ import annotations

import asyncio
import ipaddress
import re
from typing import Any

import httpx


class PVEError(Exception):
    """Erreur lisible par un humain, renvoyée telle quelle à l'interface."""


def explain(e: Exception, url: str) -> str:
    if isinstance(e, httpx.HTTPStatusError):
        code = e.response.status_code
        if code == 401:
            return "Jeton refusé (401) : vérifie l'ID du jeton et son secret."
        if code == 403:
            return ("Accès refusé (403) : le jeton n'a pas les droits pour cette opération "
                    f"({e.request.method} {e.request.url.path.replace('/api2/json', '')}). "
                    "Lecture : rôle PVEAuditor. Écriture : rôle CephAssist (voir l'écran Clusters). "
                    "Avec la séparation des privilèges, le rôle doit être donné au jeton lui-même.")
        if code == 595:
            return "Proxmox n'arrive pas à joindre ce nœud (595)."
        return f"Proxmox a répondu {code} sur {e.request.url.path}."
    text = str(e)
    if "CERTIFICATE_VERIFY_FAILED" in text or "certificate verify failed" in text:
        return ("Certificat TLS non reconnu. Pour un certificat auto-signé, "
                "décoche « Vérifier le certificat TLS ».")
    if isinstance(e, httpx.ConnectTimeout) or isinstance(e, httpx.ReadTimeout):
        return f"Délai dépassé en joignant {url}. Le conteneur voit-il ce réseau ?"
    if isinstance(e, httpx.ConnectError):
        return f"Impossible de joindre {url} : {text or 'connexion refusée'}."
    if isinstance(e, httpx.HTTPError):
        return f"Erreur réseau vers {url} : {e.__class__.__name__}."
    return str(e)


class PVEClient:
    def __init__(self, url: str, token_id: str, token_secret: str, verify_ssl: bool = True, name: str = ""):
        self.url = url.rstrip("/")
        self.base = self.url + "/api2/json"
        self.headers = {"Authorization": f"PVEAPIToken={token_id}={token_secret}"}
        self.verify = verify_ssl
        self.name = name

    @classmethod
    def from_cluster(cls, c: dict) -> "PVEClient":
        return cls(c["url"], c["token_id"], c["token_secret"], c.get("verify_ssl", True), c.get("name", ""))

    async def get(self, path: str) -> Any:
        try:
            async with httpx.AsyncClient(verify=self.verify, timeout=10) as c:
                r = await c.get(self.base + path, headers=self.headers)
                r.raise_for_status()
                return r.json().get("data")
        except httpx.HTTPError as e:
            raise PVEError(explain(e, self.url)) from e

    async def call(self, method: str, path: str, params: dict | None = None) -> Any:
        """Appel d'écriture. Les paramètres partent en formulaire (POST/PUT) ou en requête (DELETE)."""
        params = {k: (1 if v is True else 0 if v is False else v) for k, v in (params or {}).items() if v is not None and v != ""}
        try:
            async with httpx.AsyncClient(verify=self.verify, timeout=30) as c:
                if method == "DELETE":
                    r = await c.request(method, self.base + path, headers=self.headers, params=params)
                else:
                    r = await c.request(method, self.base + path, headers=self.headers, data=params)
                if r.status_code >= 400:
                    # Proxmox met la raison dans le corps ou dans le statut HTTP
                    reason = r.reason_phrase or ""
                    try:
                        body = r.json()
                        errs = body.get("errors")
                        if errs:
                            reason = "; ".join(f"{k}: {v}" for k, v in errs.items())
                        elif body.get("message"):
                            reason = body["message"]
                    except ValueError:
                        pass
                    if r.status_code in (401, 403):
                        r.raise_for_status()
                    raise PVEError(f"Proxmox a refusé {method} {path} ({r.status_code}) : {reason.strip()}")
                return r.json().get("data")
        except httpx.HTTPError as e:
            raise PVEError(explain(e, self.url)) from e

    async def task(self, upid: str) -> tuple[dict, list[str]]:
        node = upid.split(":")[1]
        from urllib.parse import quote
        st = await self.get(f"/nodes/{node}/tasks/{quote(upid, safe='')}/status")
        log = await self.soft(f"/nodes/{node}/tasks/{quote(upid, safe='')}/log?limit=500", [])
        return st, [l.get("t", "") for l in log or []]

    async def soft(self, path: str, default=None):
        """GET qui renvoie `default` au lieu d'échouer (pour les infos facultatives)."""
        try:
            return await self.get(path)
        except PVEError:
            return default

    # ---- connexion ----

    async def test(self) -> dict:
        ver = await self.get("/version")
        nodes = await self.get("/nodes")
        ceph = await self.soft("/cluster/ceph/status")
        return {
            "pve_version": ver.get("version", "?"),
            "nodes": sorted(n["node"] for n in nodes),
            "online": sum(1 for n in nodes if n.get("status") == "online"),
            "ceph": (ceph or {}).get("health", {}).get("status") if ceph else None,
        }

    async def online_nodes(self) -> list[str]:
        nodes = await self.get("/nodes")
        return sorted(n["node"] for n in nodes if n.get("status") == "online")

    # ---- vues normalisées pour l'interface ----

    async def overview(self) -> dict:
        ver, nodes = await asyncio.gather(self.get("/version"), self.get("/nodes"))
        st = await self.soft("/cluster/ceph/status")
        online = sorted(n["node"] for n in nodes if n.get("status") == "online")
        if st is None:
            return {
                "ceph_installed": False, "health": "NON INSTALLÉ", "checks": [],
                "bytes_used": 0, "bytes_total": 0, "osd_total": 0, "osd_up": 0, "osd_in": 0,
                "pg_total": 0, "pg_clean": 0, "read_bps": 0, "write_bps": 0,
                "nodes": [{"name": n["node"], "online": n.get("status") == "online",
                           "detail": "En ligne" if n.get("status") == "online" else "Hors ligne"}
                          for n in sorted(nodes, key=lambda n: n["node"])],
                "version": f"Proxmox VE {ver.get('version', '?')} · Ceph non installé",
            }
        osdmap = st.get("osdmap", {})
        osdmap = osdmap.get("osdmap", osdmap)  # anciennes versions : niveau imbriqué
        pg = st.get("pgmap", {})
        clean = sum(s.get("count", 0) for s in pg.get("pgs_by_state", [])
                    if s.get("state_name", "").startswith("active+clean"))
        checks = st.get("health", {}).get("checks", {})

        # Détail par nœud : MON / MGR / MDS et OSD up/total
        q = online[0] if online else None
        tree, mons, mgrs, mdss = await asyncio.gather(
            self.soft(f"/nodes/{q}/ceph/osd", {}) if q else asyncio.sleep(0, {}),
            self.soft(f"/nodes/{q}/ceph/mon", []) if q else asyncio.sleep(0, []),
            self.soft(f"/nodes/{q}/ceph/mgr", []) if q else asyncio.sleep(0, []),
            self.soft(f"/nodes/{q}/ceph/mds", []) if q else asyncio.sleep(0, []),
        )
        hosts = {}
        def walk(n):
            if not isinstance(n, dict):
                return
            if n.get("type") == "host":
                osds = [c for c in n.get("children", []) if c.get("type") == "osd"]
                hosts[n.get("name")] = (sum(1 for o in osds if o.get("status") == "up"), len(osds))
            for c in n.get("children", []) or []:
                walk(c)
        walk((tree or {}).get("root", tree))

        def svc(items, label):
            out = {}
            for m in items or []:
                h = m.get("host") or m.get("name")
                state = m.get("state", "")
                out.setdefault(h, []).append(label + (" actif" if state == "active" and label != "MON" else ""))
            return out
        roles = {}
        for d in (svc(mons, "MON"), svc(mgrs, "MGR"), svc(mdss, "MDS")):
            for h, v in d.items():
                roles.setdefault(h, []).extend(v)

        node_list = []
        for n in sorted(nodes, key=lambda n: n["node"]):
            name = n["node"]
            up, tot = hosts.get(name, (0, 0))
            parts = roles.get(name, []) + ([f"{up}/{tot} OSD"] if tot else [])
            ok = n.get("status") == "online" and up == tot
            node_list.append({"name": name, "online": ok,
                              "detail": " · ".join(parts) or ("En ligne" if n.get("status") == "online" else "Hors ligne")})
        return {
            "ceph_installed": True,
            "health": st.get("health", {}).get("status", "UNKNOWN"),
            "checks": [{"code": k, "severity": v.get("severity"),
                        "message": v.get("summary", {}).get("message", "")} for k, v in checks.items()],
            "bytes_used": pg.get("bytes_used", 0), "bytes_total": pg.get("bytes_total", 0),
            "osd_total": osdmap.get("num_osds", 0), "osd_up": osdmap.get("num_up_osds", 0),
            "osd_in": osdmap.get("num_in_osds", 0),
            "pg_total": pg.get("num_pgs", 0), "pg_clean": clean,
            "read_bps": pg.get("read_bytes_sec", 0), "write_bps": pg.get("write_bytes_sec", 0),
            "nodes": node_list,
            "version": f"Proxmox VE {ver.get('version', '?')}",
        }

    async def disks(self, node: str) -> list[dict]:
        rows = await self.get(f"/nodes/{node}/disks/list")
        out = []
        for r in rows:
            health = (r.get("health") or "UNKNOWN").upper()
            osd = r.get("osdid")
            if isinstance(osd, str):
                osd = int(osd) if osd.lstrip("-").isdigit() else -1
            used = r.get("used") or ""
            out.append({
                "dev": (r.get("devpath") or "").replace("/dev/", ""),
                "model": r.get("model") or r.get("vendor") or "",
                "type": (r.get("type") or "").upper(),
                "size": r.get("size", 0),
                "health": health + (f" · {r['wearout']} % restant" if isinstance(r.get("wearout"), int) else ""),
                "usage": f"osd.{osd}" if osd is not None and osd >= 0 else (used or "libre"),
                "failed": health not in ("PASSED", "OK", "UNKNOWN", ""),
            })
        return sorted(out, key=lambda d: d["dev"])

    async def pools(self) -> list[dict]:
        node = (await self.online_nodes())[0]
        rows, storages = await asyncio.gather(self.get(f"/nodes/{node}/ceph/pool"), self.soft("/storage", []))
        by_pool = {}
        for s in storages or []:
            if s.get("type") == "rbd":
                by_pool.setdefault(s.get("pool", "rbd"), []).append(s.get("storage"))
        out = []
        for p in rows:
            name = p.get("pool_name")
            app = ", ".join((p.get("application_metadata") or {}).keys()) or "—"
            pctv = p.get("percent_used", 0) or 0
            pctv = pctv * 100 if pctv <= 1 else pctv
            out.append({
                "name": name, "protection": f"Réplica {p.get('size')} / {p.get('min_size')}",
                "rule": p.get("crush_rule_name", ""), "pg": p.get("pg_num"), "app": app,
                "bytes_used": p.get("bytes_used", 0), "percent": round(pctv, 1),
                "storage": ", ".join(by_pool.get(name, [])), "desc": "",
                "size": p.get("size"), "min_size": p.get("min_size"),
                "autoscale": p.get("pg_autoscale_mode"), "type": p.get("type", "replicated"),
            })
        return out

    async def ceph_networks(self) -> tuple[str, str]:
        """Lit public_network / cluster_network dans ceph.conf s'il existe."""
        nodes = await self.online_nodes()
        conf = await self.soft(f"/nodes/{nodes[0]}/ceph/config", "") if nodes else ""
        def find(key):
            m = re.search(rf"^\s*{key}[ _]network\s*=\s*([0-9a-fA-F.:/]+)", conf or "", re.M)
            return m.group(1) if m else ""
        return find("public"), find("cluster")

    async def network_check(self, public: str, cluster: str) -> list[dict]:
        nets = {}
        for k, v in (("public", public), ("cluster", cluster)):
            try:
                nets[k] = ipaddress.ip_network(v, strict=False) if v else None
            except ValueError:
                nets[k] = None
        nodes = await self.online_nodes()
        ifaces = await asyncio.gather(*(self.soft(f"/nodes/{n}/network", []) for n in nodes))
        rows = []
        for node, lst in zip(nodes, ifaces):
            row = {"node": node}
            for k in ("public", "cluster"):
                hit = None
                for i in lst or []:
                    for cidr in (i.get("cidr"), i.get("cidr6")):
                        if not cidr or nets[k] is None:
                            continue
                        try:
                            if ipaddress.ip_interface(cidr).ip in nets[k]:
                                hit = i
                        except ValueError:
                            pass
                row[k] = f"{hit['iface']} · {hit.get('address') or hit.get('cidr','').split('/')[0]}" if hit else "—"
                row[k + "_mtu"] = int(hit.get("mtu") or 1500) if hit else None
            rows.append(row)
        mtus = {r["cluster_mtu"] for r in rows if r["cluster_mtu"]}
        common = max(mtus) if mtus else None
        for r in rows:
            r["mtu"] = r["cluster_mtu"] or r["public_mtu"] or "—"
            if r["public"] == "—" or r["cluster"] == "—":
                r["ok"], r["test"] = False, "aucune interface dans ce réseau"
            elif len(mtus) > 1 and r["cluster_mtu"] != common:
                r["ok"], r["test"] = False, f"MTU différent sur {r['cluster'].split(' ')[0]}"
            else:
                r["ok"], r["test"] = True, "interface trouvée"
        return rows

    # ---- lectures avancées ----

    async def first_node(self) -> str:
        nodes = await self.online_nodes()
        if not nodes:
            raise PVEError("Aucun nœud en ligne.")
        return nodes[0]

    async def status(self) -> dict:
        return await self.get("/cluster/ceph/status")

    async def flags(self) -> list[dict]:
        return await self.soft("/cluster/ceph/flags", []) or []

    async def osd_tree(self) -> dict:
        n = await self.first_node()
        return await self.get(f"/nodes/{n}/ceph/osd")

    async def rules(self) -> list[str]:
        n = await self.first_node()
        return [r.get("name") for r in await self.soft(f"/nodes/{n}/ceph/rules", []) or []]

    async def crush_text(self) -> str:
        n = await self.first_node()
        return await self.soft(f"/nodes/{n}/ceph/crush", "") or ""

    async def ceph_log(self, limit: int = 300) -> list[str]:
        n = await self.first_node()
        rows = await self.soft(f"/nodes/{n}/ceph/log?limit={limit}", []) or []
        return [r.get("t", "") for r in rows]

    async def node_memory(self) -> dict:
        nodes = await self.online_nodes()
        st = await asyncio.gather(*(self.soft(f"/nodes/{n}/status", {}) for n in nodes))
        return {n: (s or {}).get("memory", {}).get("total", 0) for n, s in zip(nodes, st)}

    async def permissions(self) -> dict:
        return await self.soft("/access/permissions", {}) or {}

    async def raw_pools(self) -> list[dict]:
        n = await self.first_node()
        return await self.get(f"/nodes/{n}/ceph/pool")

    async def storage_images(self, storage: str) -> int:
        n = await self.first_node()
        rows = await self.soft(f"/nodes/{n}/storage/{storage}/content", []) or []
        return sum(1 for r in rows if r.get("content") in ("images", "rootdir"))
