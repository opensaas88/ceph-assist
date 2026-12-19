"""Stockage des clusters Proxmox saisis dans l'interface (fichier JSON dans /data)."""
from __future__ import annotations

import json
import os
import re
import secrets
from pathlib import Path

DATA = Path(os.getenv("CEPH_ASSIST_DATA") or os.getenv("CEPHFORGE_DATA") or "/data")  # ancien nom accepté
FILE = DATA / "clusters.json"

TOKEN_RE = re.compile(r"^[^@\s!]+@[^@\s!]+![A-Za-z0-9][A-Za-z0-9_.-]*$")
URL_RE = re.compile(r"^https?://[A-Za-z0-9.\-\[\]:]+(:\d+)?/?$")


def _empty() -> dict:
    return {"active": "demo", "clusters": []}


def load() -> dict:
    try:
        cfg = json.loads(FILE.read_text())
        cfg.setdefault("clusters", [])
        cfg.setdefault("active", "demo")
    except (FileNotFoundError, ValueError):
        cfg = _empty()
    # Premier démarrage : reprendre un cluster défini par variables d'environnement.
    if not cfg["clusters"] and os.getenv("PVE_URL") and os.getenv("PVE_TOKEN_SECRET"):
        c = {
            "id": "env",
            "name": os.getenv("CLUSTER_NAME", "proxmox"),
            "url": os.getenv("PVE_URL", "").rstrip("/"),
            "token_id": os.getenv("PVE_TOKEN_ID", ""),
            "token_secret": os.getenv("PVE_TOKEN_SECRET", ""),
            "verify_ssl": os.getenv("PVE_VERIFY_SSL", "true").lower() not in ("0", "false", "no"),
        }
        cfg = {"active": "env", "clusters": [c]}
    return cfg


def save(cfg: dict) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg, indent=2, ensure_ascii=False))
    os.chmod(tmp, 0o600)
    os.replace(tmp, FILE)


def validate(name: str, url: str, token_id: str, token_secret: str) -> list[str]:
    errors = []
    if not name or len(name) > 40:
        errors.append("Donne un nom au cluster (40 caractères max).")
    if not URL_RE.match(url or ""):
        errors.append("URL invalide. Exemple : https://pve1.lan:8006")
    if not TOKEN_RE.match(token_id or ""):
        errors.append("ID de jeton invalide. Format : utilisateur@royaume!nom-du-jeton (ex. root@pam!ceph-assist)")
    if not token_secret:
        errors.append("Le secret du jeton est obligatoire.")
    return errors


def new_id() -> str:
    return secrets.token_hex(4)


def public(c: dict, active: str) -> dict:
    """Vue d'un cluster sans son secret."""
    return {"id": c["id"], "name": c["name"], "url": c["url"], "token_id": c["token_id"],
            "verify_ssl": c["verify_ssl"], "active": c["id"] == active, "write": bool(c.get("write")),
            "secret_hint": "••••" + c["token_secret"][-4:] if len(c.get("token_secret", "")) > 8 else "••••"}
