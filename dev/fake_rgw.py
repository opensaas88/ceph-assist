"""Faux RGW Admin Ops API : vérifie réellement la signature S3 v4 et garde un état en mémoire."""
import json
import secrets
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from botocore.auth import S3SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials

app = FastAPI()
KEYS = {"ADMINKEY": "adminsecret"}
USERS = {"ceph-assist-admin": {"user_id": "ceph-assist-admin", "display_name": "Ceph Assist", "email": "", "suspended": 0, "max_buckets": 1000,
                             "keys": [{"user": "ceph-assist-admin", "access_key": "ADMINKEY", "secret_key": "adminsecret"}],
                             "caps": [{"type": "users", "perm": "*"}, {"type": "buckets", "perm": "*"}],
                             "user_quota": {"enabled": False, "max_size": -1, "max_objects": -1}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}}}
BUCKETS = {"photos": {"bucket": "photos", "owner": "ceph-assist-admin", "pool": "default.rgw.buckets.data", "num_shards": 11,
                      "usage": {"rgw.main": {"size_actual": 5_000_000_000, "num_objects": 1200}}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}}}
LOG = []


def err(code, status):
    return JSONResponse({"Code": code}, status_code=status)


@app.middleware("http")
async def sig(request: Request, call_next):
    auth = request.headers.get("authorization", "")
    if not auth.startswith("AWS4-HMAC-SHA256 Credential="):
        return err("AccessDenied", 403)
    ak = auth.split("Credential=")[1].split("/")[0]
    if ak not in KEYS:
        return err("InvalidAccessKeyId", 403)
    body = await request.body()
    # recalcul de la signature avec le même algorithme, à partir de ce qui a été reçu
    hdr = {k: request.headers[k] for k in ("content-md5", "content-type") if k in request.headers and request.method == "PUT" and "versioning" in request.url.query}
    r = AWSRequest(method=request.method, url=str(request.url), data=body, headers={"Content-MD5": hdr["content-md5"], "Content-Type": hdr["content-type"]} if hdr else {})
    r.context["timestamp"] = request.headers["x-amz-date"]
    region = auth.split("Credential=")[1].split("/")[2]
    a = S3SigV4Auth(Credentials(ak, KEYS[ak]), "s3", region)
    a._modify_request_before_signing(r)
    sig_ = a.signature(a.string_to_sign(r, a.canonical_request(r)), r)
    if not auth.endswith("Signature=" + sig_):
        return err("SignatureDoesNotMatch", 403)
    LOG.append(f"{request.method} {request.url.path}?{request.url.query}")
    request.state.owner = next((u for u, d in USERS.items() for k in d["keys"] if k["access_key"] == ak), None)
    request.state.body = body
    return await call_next(request)


def q(request):
    return dict(request.query_params)


def stats(uid):
    bs = [b for b in BUCKETS.values() if b["owner"] == uid]
    return {"size_actual": sum(b["usage"].get("rgw.main",{}).get("size_actual",0) for b in bs), "num_objects": sum(b["usage"].get("rgw.main",{}).get("num_objects",0) for b in bs)}


@app.get("/admin/metadata/user")
def mu(): return list(USERS)

@app.get("/admin/metadata/bucket")
def mb(): return list(BUCKETS)

@app.get("/admin/user")
def gu(request: Request):
    uid = q(request)["uid"]
    if uid not in USERS: return err("NoSuchUser", 404)
    return {**USERS[uid], "stats": stats(uid)}

@app.put("/admin/user")
def pu(request: Request):
    p = q(request); uid = p["uid"]
    if "quota" in p:
        USERS[uid][f"{p['quota-type']}_quota"] = {"enabled": p["enabled"] == "True", "max_size": int(p["max-size"]), "max_objects": int(p["max-objects"])}
        return Response(status_code=200)
    if "key" in p:
        k = {"user": uid, "access_key": p.get("access-key") or secrets.token_hex(10).upper(), "secret_key": p.get("secret-key") or secrets.token_urlsafe(30)}
        USERS[uid]["keys"].append(k); KEYS[k["access_key"]] = k["secret_key"]
        return USERS[uid]["keys"]
    if uid in USERS: return err("UserAlreadyExists", 409)
    k = {"user": uid, "access_key": secrets.token_hex(10).upper(), "secret_key": secrets.token_urlsafe(30)}
    USERS[uid] = {"user_id": uid, "display_name": p["display-name"], "email": p.get("email", ""), "suspended": 0, "max_buckets": int(p.get("max-buckets", 1000)),
                  "keys": [k], "caps": [], "user_quota": {"enabled": False, "max_size": -1, "max_objects": -1}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}}
    KEYS[k["access_key"]] = k["secret_key"]
    return USERS[uid]

@app.post("/admin/user")
def mod(request: Request):
    p = q(request); u = USERS[p["uid"]]
    if "suspended" in p: u["suspended"] = int(p["suspended"])
    if "display-name" in p: u["display_name"] = p["display-name"]
    if "email" in p: u["email"] = p["email"]
    if "max-buckets" in p: u["max_buckets"] = int(p["max-buckets"])
    return u

@app.delete("/admin/user")
def du(request: Request):
    p = q(request); uid = p["uid"]
    if "key" in p:
        USERS[uid]["keys"] = [k for k in USERS[uid]["keys"] if k["access_key"] != p["access-key"]]; KEYS.pop(p["access-key"], None)
        return Response(status_code=200)
    USERS.pop(uid)
    return Response(status_code=200)

@app.get("/admin/bucket")
def gb(): return list(BUCKETS.values())

@app.put("/admin/bucket")
def qb(request: Request):
    p = q(request)
    if "quota" not in p:
        BUCKETS[p["bucket"]]["owner"] = p["uid"]; return BUCKETS[p["bucket"]]
    BUCKETS[p["bucket"]]["bucket_quota"] = {"enabled": p["enabled"] == "True", "max_size": int(p["max-size"]), "max_objects": int(p["max-objects"])}
    return Response(status_code=200)

@app.delete("/admin/bucket")
def db(request: Request):
    p = q(request)
    if BUCKETS[p["bucket"]]["usage"].get("rgw.main",{}).get("num_objects",0) and p.get("purge-objects") != "True":
        return err("BucketNotEmpty", 409)
    BUCKETS.pop(p["bucket"]); return Response(status_code=200)

@app.put("/{bucket}")
async def s3put(bucket: str, request: Request):
    if "versioning" in request.url.query:
        if b"<Status>Enabled</Status>" not in request.state.body: return err("MalformedXML", 400)
        BUCKETS[bucket]["versioning"] = "Enabled"; return Response(status_code=200)
    if bucket in BUCKETS: return err("BucketAlreadyExists", 409)
    BUCKETS[bucket] = {"bucket": bucket, "owner": request.state.owner, "id": "zone.1." + bucket, "pool": "default.rgw.buckets.data", "num_shards": 11,
                       "usage": {}, "bucket_quota": {"enabled": False, "max_size": -1, "max_objects": -1}}
    return Response(status_code=200)

@app.get("/log")
def log(): return LOG
