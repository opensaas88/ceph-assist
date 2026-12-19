"""Client de l'API d'administration de la RADOS Gateway (Admin Ops API), signée en S3 v4."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
from urllib.parse import quote

import httpx
from botocore.auth import S3SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials

UID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.@$-]{0,63}$")
BUCKET_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")

ADMIN_CMD = ('radosgw-admin user create --uid=ceph-assist-admin --display-name="Ceph Assist" '
             '--caps="users=*;buckets=*;metadata=read;usage=read;zone=read"')


class RGWError(Exception):
    pass


def _q(params: dict) -> str:
    """Chaîne de requête de l'Admin API : un paramètre à None devient un drapeau nu (?quota&uid=…)."""
    parts = []
    for k, v in params.items():
        if v is None:
            parts.append(quote(k, safe=""))
        else:
            if isinstance(v, bool):
                v = "True" if v else "False"
            parts.append(f"{quote(k, safe='')}={quote(str(v), safe='')}")
    return "&".join(parts)


class RGWClient:
    def __init__(self, url: str, access_key: str, secret_key: str, verify_ssl: bool = True, region: str = "us-east-1"):
        self.url = url.rstrip("/")
        self.creds = Credentials(access_key, secret_key)
        self.verify = verify_ssl
        self.region = region or "us-east-1"

    @classmethod
    def from_conf(cls, c: dict) -> "RGWClient":
        return cls(c["url"], c["access_key"], c["secret_key"], c.get("verify_ssl", True), c.get("region", "us-east-1"))

    async def req(self, method: str, path: str, params: dict | None = None, body: dict | None = None):
        q = _q({**(params or {}), "format": "json"})
        data = json.dumps(body).encode() if body is not None else b""
        return await self._send(method, f"{self.url}{path}?{q}", data, self.creds)

    async def s3(self, method: str, path: str, creds: Credentials, query: str = "", data: bytes = b"", headers: dict | None = None):
        """Appel S3 classique (pas l'API d'admin), avec les identifiants d'un utilisateur."""
        return await self._send(method, f"{self.url}{path}" + (f"?{query}" if query else ""), data, creds, headers)

    async def _send(self, method, url, data, creds, extra=None):
        r = AWSRequest(method=method, url=url, data=data, headers=extra or {})
        S3SigV4Auth(creds, "s3", self.region).add_auth(r)
        headers = dict(r.headers.items())
        try:
            async with httpx.AsyncClient(verify=self.verify, timeout=20) as c:
                resp = await c.request(method, url, headers=headers, content=data)
        except httpx.HTTPError as e:
            t = str(e)
            if "CERTIFICATE_VERIFY_FAILED" in t:
                raise RGWError("Certificat TLS de la gateway non reconnu : décoche « Vérifier le certificat » pour un certificat auto-signé.")
            raise RGWError(f"Gateway injoignable ({self.url}) : {t or e.__class__.__name__}. Le conteneur voit-il ce réseau et ce port ?")
        if resp.status_code >= 400:
            code = ""
            try:
                code = resp.json().get("Code", "")
            except ValueError:
                m = re.search(r"<Code>([^<]+)</Code>", resp.text)
                code = m.group(1) if m else ""
            hints = {
                "InvalidAccessKeyId": "Clé d'accès inconnue de la gateway.",
                "SignatureDoesNotMatch": "Clé secrète incorrecte.",
                "AccessDenied": "L'utilisateur n'a pas les droits d'administration (caps). Voir la commande radosgw-admin proposée.",
                "NoSuchUser": "Utilisateur introuvable.",
                "NoSuchBucket": "Bucket introuvable.",
                "UserAlreadyExists": "Cet identifiant d'utilisateur existe déjà.",
                "BucketNotEmpty": "Le bucket n'est pas vide.",
                "BucketAlreadyExists": "Ce nom de bucket est déjà pris (les noms sont uniques sur toute la gateway).",
                "BucketAlreadyOwnedByYou": "Ce bucket existe déjà pour cet utilisateur.",
                "TooManyBuckets": "L'utilisateur a atteint son nombre maximal de buckets.",
                "InvalidBucketName": "Nom de bucket refusé par la gateway.",
                "KeyExists": "Cette access key existe déjà chez un autre utilisateur.",
                "InvalidAccessKey": "Access key refusée (format).",
                "InvalidSecretKey": "Secret key refusée (format).",
                "EmailExists": "Cet e-mail est déjà utilisé par un autre utilisateur.",
                "BucketLinkFailed": "Impossible de rattacher le bucket à cet utilisateur.",
                "InvalidArgument": "Paramètre refusé par la gateway.",
            }
            raise RGWError(f"{hints.get(code, 'La gateway a refusé la requête.')} ({resp.status_code}{' ' + code if code else ''})")
        if not resp.content:
            return None
        try:
            return resp.json()
        except ValueError:
            return None

    # ---- lecture ----

    async def test(self) -> dict:
        uids = await self.req("GET", "/admin/metadata/user")
        buckets = await self.req("GET", "/admin/metadata/bucket")
        return {"users": len(uids or []), "buckets": len(buckets or [])}

    async def users(self) -> list[dict]:
        uids = await self.req("GET", "/admin/metadata/user") or []
        sem = asyncio.Semaphore(8)

        async def one(uid):
            async with sem:
                try:
                    return await self.req("GET", "/admin/user", {"uid": uid, "stats": True})
                except RGWError:
                    return {"user_id": uid}
        infos = await asyncio.gather(*(one(u) for u in uids[:500]))
        return [clean_user(i) for i in infos]

    async def buckets(self) -> list[dict]:
        rows = await self.req("GET", "/admin/bucket", {"stats": True}) or []
        return [clean_bucket(b) for b in rows if isinstance(b, dict)]

    # ---- écriture ----

    async def user_create(self, uid, display_name, email="", max_buckets=None) -> dict:
        p = {"uid": uid, "display-name": display_name, "generate-key": True}
        if email:
            p["email"] = email
        if max_buckets not in (None, ""):
            p["max-buckets"] = int(max_buckets)
        return await self.req("PUT", "/admin/user", p)

    async def user_suspend(self, uid, suspended: bool):
        return await self.req("POST", "/admin/user", {"uid": uid, "suspended": 1 if suspended else 0})

    async def user_delete(self, uid, purge: bool):
        return await self.req("DELETE", "/admin/user", {"uid": uid, "purge-data": purge})

    async def key_create(self, uid, access_key: str = "", secret_key: str = "") -> list[dict]:
        p = {"key": None, "uid": uid, "key-type": "s3"}
        if access_key or secret_key:
            if access_key:
                p["access-key"] = access_key
            if secret_key:
                p["secret-key"] = secret_key
        else:
            p["generate-key"] = True
        return await self.req("PUT", "/admin/user", p)

    async def user_info(self, uid) -> dict:
        return await self.req("GET", "/admin/user", {"uid": uid})

    async def user_modify(self, uid, display_name=None, email=None, max_buckets=None):
        p = {"uid": uid}
        if display_name:
            p["display-name"] = display_name
        if email is not None:
            p["email"] = email
        if max_buckets not in (None, ""):
            p["max-buckets"] = int(max_buckets)
        return await self.req("POST", "/admin/user", p)

    async def bucket_link(self, bucket, bucket_id, uid):
        p = {"bucket": bucket, "uid": uid}
        if bucket_id:
            p["bucket-id"] = bucket_id
        return await self.req("PUT", "/admin/bucket", p)

    async def bucket_create(self, owner: str, bucket: str, versioning: bool) -> None:
        """Crée le bucket au nom de son propriétaire via une clé temporaire, supprimée ensuite."""
        keys = await self.key_create(owner, access_key="CATMP" + base64.b32encode(hashlib.sha256(bucket.encode() + str(asyncio.get_running_loop().time()).encode()).digest()).decode()[:15])
        tmp = next((k for k in keys or [] if str(k.get("access_key", "")).startswith("CATMP")), None)
        if not tmp:
            raise RGWError("Impossible de créer la clé temporaire du propriétaire.")
        creds = Credentials(tmp["access_key"], tmp["secret_key"])
        try:
            await asyncio.sleep(0.5)  # laisse la clé se propager dans la gateway
            await self.s3("PUT", f"/{bucket}", creds)
            if versioning:
                xml = (b'<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
                       b"<Status>Enabled</Status></VersioningConfiguration>")
                md5 = base64.b64encode(hashlib.md5(xml).digest()).decode()
                await self.s3("PUT", f"/{bucket}", creds, "versioning", xml, {"Content-MD5": md5, "Content-Type": "application/xml"})
        finally:
            try:
                await self.key_delete(owner, tmp["access_key"])
            except RGWError:
                pass

    async def key_delete(self, uid, access_key):
        return await self.req("DELETE", "/admin/user", {"key": None, "uid": uid, "key-type": "s3", "access-key": access_key})

    async def quota(self, uid, qtype: str, enabled: bool, max_size: int, max_objects: int, bucket: str | None = None):
        body = {"enabled": enabled, "max_size": max_size, "max_size_kb": max_size // 1024 if max_size > 0 else -1,
                "max_objects": max_objects}
        if bucket:
            return await self.req("PUT", "/admin/bucket", {"quota": None, "uid": uid, "bucket": bucket,
                                                           "max-size": max_size, "max-objects": max_objects, "enabled": enabled}, body)
        return await self.req("PUT", "/admin/user", {"quota": None, "uid": uid, "quota-type": qtype,
                                                     "max-size": max_size, "max-objects": max_objects, "enabled": enabled}, body)

    async def bucket_delete(self, bucket, purge: bool):
        return await self.req("DELETE", "/admin/bucket", {"bucket": bucket, "purge-objects": purge})


def _q_out(q: dict | None) -> dict:
    q = q or {}
    size = q.get("max_size", -1)
    if (size is None or size < 0) and q.get("max_size_kb", -1) not in (None, -1):
        size = q["max_size_kb"] * 1024
    return {"enabled": bool(q.get("enabled")), "max_size": size if size is not None else -1,
            "max_objects": q.get("max_objects", -1)}


def clean_user(u: dict) -> dict:
    """Vue d'un utilisateur sans aucune clé secrète."""
    st = u.get("stats") or {}
    return {
        "uid": u.get("user_id", ""), "name": u.get("display_name", ""), "email": u.get("email", ""),
        "suspended": bool(u.get("suspended")), "max_buckets": u.get("max_buckets"),
        "keys": [{"access_key": k.get("access_key"), "user": k.get("user")} for k in u.get("keys", []) or []],
        "size": st.get("size_actual", st.get("size", 0)) or 0, "objects": st.get("num_objects", 0) or 0,
        "user_quota": _q_out(u.get("user_quota")), "bucket_quota": _q_out(u.get("bucket_quota")),
        "caps": [f"{c.get('type')}={c.get('perm')}" for c in u.get("caps", []) or []],
    }


def clean_bucket(b: dict) -> dict:
    main = (b.get("usage") or {}).get("rgw.main", {}) or {}
    return {
        "name": b.get("bucket", ""), "owner": b.get("owner", ""), "id": b.get("id", ""), "pool": b.get("pool") or (b.get("explicit_placement") or {}).get("data_pool", ""),
        "size": main.get("size_actual", main.get("size", 0)) or 0, "objects": main.get("num_objects", 0) or 0,
        "shards": b.get("num_shards"), "created": b.get("creation_time") or b.get("mtime", ""),
        "quota": _q_out(b.get("bucket_quota")),
    }
