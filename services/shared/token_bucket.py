"""Token-bucket rate limiting for code runs, queries and submissions.

Each (rule, subject) pair has a bucket of ``burst`` tokens that refills at one
token every ``every`` seconds. A request takes one token; with none left it is
refused with the seconds until the next token. Buckets live in MongoDB
(``rate_buckets``) so every Vercel instance shares the same count; each check
is one read and one compare-and-set write. Idle buckets expire on their own.

Workspace and exam use the same algorithm with different subjects and limits:

* workspace rules are keyed by the signed-in account (or IP when signed out);
* exam rules are keyed by room + student, never by IP, because a whole lab
  often shares one public address.

Limits are editable live from the admin portal (``rate_limit_settings``).
If MongoDB is unreachable the check allows the request: rate limiting must
never take the site down.
"""

from __future__ import annotations

import math
import os
import threading
import time
from datetime import datetime, timedelta, timezone

from utils.logger import get_logger

log = get_logger(__name__)

BUCKETS = "rate_buckets"
SETTINGS = "rate_limit_settings"
SETTINGS_ID = "limits"
SETTINGS_TTL = 10

# rule -> (burst, seconds per token, label shown to the user)
DEFAULT_RULES: dict[str, dict] = {
    "workspace.run":    {"burst": 5,  "every": 6.0,  "label": "running code"},
    "workspace.query":  {"burst": 8,  "every": 4.0,  "label": "running queries"},
    "exam.run":         {"burst": 6,  "every": 5.0,  "label": "running code"},
    "exam.query":       {"burst": 8,  "every": 4.0,  "label": "running queries"},
    "exam.submit":      {"burst": 3,  "every": 10.0, "label": "submitting"},
}
LIMITS = {"burst": (1, 100), "every": (0.5, 600.0)}

_indexed = False
_lock = threading.Lock()
_settings_cache = {"at": 0.0, "doc": {}}


def enabled() -> bool:
    if os.getenv("RATE_LIMITS", "1").strip().lower() in {"0", "false", "no", "off"}:
        return False
    return _stored().get("enabled", True) is not False


def _db():
    from services.shared.redis_client import get_exam_db
    return get_exam_db()


def _buckets():
    global _indexed
    db = _db()
    if db is None:
        return None
    coll = db[BUCKETS]
    if not _indexed:
        with _lock:
            if not _indexed:
                try:
                    coll.create_index("expireAt", expireAfterSeconds=0, name="ttl_expire")
                except Exception as exc:
                    log.warning("rate_bucket_index_failed", error=str(exc)[:200])
                _indexed = True
    return coll


def _stored() -> dict:
    now = time.monotonic()
    if now - _settings_cache["at"] < SETTINGS_TTL:
        return _settings_cache["doc"]
    doc = _settings_cache["doc"]
    try:
        db = _db()
        if db is not None:
            doc = db[SETTINGS].find_one({"_id": SETTINGS_ID}) or {}
    except Exception as exc:
        log.warning("rate_settings_read_failed", error=str(exc)[:200])
    _settings_cache.update(at=now, doc=doc)
    return doc


def _field(name: str) -> str:
    """MongoDB treats dots as nesting, so rule names are stored with "__"."""
    return name.replace(".", "__")


def rules() -> dict:
    stored = {k.replace("__", "."): v for k, v in (_stored().get("rules") or {}).items()}
    out = {}
    for name, rule in DEFAULT_RULES.items():
        merged = dict(rule)
        for key, (low, high) in LIMITS.items():
            value = (stored.get(name) or {}).get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                merged[key] = max(low, min(high, float(value) if key == "every" else int(value)))
        merged["custom"] = bool(stored.get(name))
        out[name] = merged
    return out


def update_settings(changes: dict, by: str = "") -> dict:
    """``{"enabled": bool, "rules": {name: {"burst": n, "every": s} | None}}``"""
    db = _db()
    if db is None:
        raise ValueError("Database unavailable")
    sets, unsets = {}, {}
    if "enabled" in changes:
        if not isinstance(changes["enabled"], bool):
            raise ValueError("enabled must be true or false")
        sets["enabled"] = changes["enabled"]
    for name, rule in (changes.get("rules") or {}).items():
        if name not in DEFAULT_RULES:
            raise ValueError(f"Unknown rule {name}")
        if rule is None:
            unsets[f"rules.{_field(name)}"] = ""
            continue
        clean = {}
        for key, (low, high) in LIMITS.items():
            if key not in rule:
                continue
            try:
                value = float(rule[key]) if key == "every" else int(rule[key])
            except (TypeError, ValueError):
                raise ValueError(f"{name}.{key} must be a number")
            if not low <= value <= high:
                raise ValueError(f"{name}.{key} must be between {low} and {high}")
            clean[key] = value
        if clean:
            sets[f"rules.{_field(name)}"] = clean
    update = {"$set": {**sets, "updatedAt": datetime.now(timezone.utc), "updatedBy": by}}
    if unsets:
        update["$unset"] = unsets
    db[SETTINGS].update_one({"_id": SETTINGS_ID}, update, upsert=True)
    _settings_cache["at"] = 0.0
    return snapshot()


def snapshot() -> dict:
    stored = _stored()
    return {"enabled": enabled(), "rules": rules(), "updatedAt": stored.get("updatedAt"), "updatedBy": stored.get("updatedBy")}


def consume(rule_name: str, subject: str) -> dict:
    """Take one token. Returns {allowed, remaining, retryAfter, burst, every, label}."""
    rule = rules()[rule_name]
    burst, every = int(rule["burst"]), float(rule["every"])
    result = {"allowed": True, "remaining": burst, "retryAfter": 0, "burst": burst, "every": every,
              "label": rule["label"], "rule": rule_name}
    if not enabled() or not subject:
        return result
    try:
        coll = _buckets()
        if coll is None:
            return result
        key = f"{rule_name}|{subject}"
        for _ in range(6):                                    # compare-and-set retries under contention
            now = time.time()
            doc = coll.find_one({"_id": key})
            if doc is None:
                tokens, version = float(burst), 0
            else:
                elapsed = max(0.0, now - float(doc.get("at") or now))
                tokens = min(float(burst), float(doc.get("tokens", burst)) + elapsed / every)
                version = int(doc.get("v") or 0)
            allowed = tokens >= 1.0
            new_tokens = tokens - 1.0 if allowed else tokens
            fields = {"tokens": new_tokens, "at": now, "v": version + 1, "rule": rule_name,
                      "expireAt": datetime.now(timezone.utc) + timedelta(seconds=burst * every + 60)}
            if doc is None:
                try:
                    coll.insert_one({"_id": key, **fields})
                except Exception:                              # someone else created it first
                    continue
            elif not coll.update_one({"_id": key, "v": version}, {"$set": fields}).modified_count:
                continue
            result.update(allowed=allowed, remaining=int(math.floor(new_tokens)),
                          retryAfter=0 if allowed else max(1, int(math.ceil((1.0 - tokens) * every))))
            return result
        return result                                          # heavy contention: let it through
    except Exception as exc:
        log.warning("rate_limit_check_failed", rule=rule_name, error=str(exc)[:200])
        return result


def message(info: dict) -> str:
    wait = int(info.get("retryAfter") or 1)
    return (f"You're {info.get('label', 'sending requests')} too fast. "
            f"Please wait {wait} second{'s' if wait != 1 else ''} and try again.")
