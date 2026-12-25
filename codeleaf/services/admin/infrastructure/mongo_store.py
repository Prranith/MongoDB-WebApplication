"""Admin sessions and audit events in the admin service's own database.

``sessions``      {_id: sha256(token), email, role, csrfHash, createdAt, lastSeenAt, expiresAt (TTL)}
``audit_events``  {adminEmail, role, action, target, outcome, metadata, correlationId, createdAt (TTL 365 d)}

Indexes are created by the idempotent :func:`prepare_admin_sessions` and
:func:`prepare_audit_log`, called once from the composition root, so building
an adapter does no database work.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from pymongo import DESCENDING
from pymongo.database import Database

from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.admin.domain.model import AdminSession, AuditEntry, Outcome
from codeleaf.services.admin.domain.roles import Role

AUDIT_RETENTION = timedelta(days=365)


def prepare_admin_sessions(db: Database) -> Database:
    """Create the ``sessions`` TTL index (idempotent) and return the database."""
    ensure_ttl_index(db["sessions"], "expiresAt")
    return db


def prepare_audit_log(db: Database) -> Database:
    """Create the ``audit_events`` retention index (idempotent) and return the database."""
    ensure_index(db["audit_events"], [("createdAt", DESCENDING)], name="createdAt_ttl",
                 expireAfterSeconds=int(AUDIT_RETENTION.total_seconds()))
    return db


class MongoSessionStore:
    def __init__(self, db: Database) -> None:
        self._sessions = db["sessions"]

    def create(self, session: AdminSession) -> None:
        self._sessions.insert_one({
            "_id": session.token_hash, "email": session.email, "role": session.role.value,
            "csrfHash": session.csrf_hash, "createdAt": session.created_at, "lastSeenAt": session.last_seen_at,
            "expiresAt": session.expires_at,
        })

    def find_active(self, token_hash: str, now: datetime) -> AdminSession | None:
        doc = self._sessions.find_one({"_id": token_hash, "expiresAt": {"$gt": now}})
        if doc is None:
            return None
        try:
            role = Role.parse(doc.get("role", ""))
        except ValueError:
            return None  # a record with an unknown role grants nothing
        return AdminSession(token_hash=doc["_id"], email=doc["email"], role=role, csrf_hash=doc["csrfHash"],
                            created_at=doc["createdAt"], last_seen_at=doc["lastSeenAt"], expires_at=doc["expiresAt"])

    def touch(self, token_hash: str, at: datetime) -> None:
        self._sessions.update_one({"_id": token_hash}, {"$set": {"lastSeenAt": at}})

    def delete(self, token_hash: str) -> None:
        self._sessions.delete_one({"_id": token_hash})


class MongoAuditLog:
    RETENTION = AUDIT_RETENTION

    def __init__(self, db: Database) -> None:
        self._events = db["audit_events"]

    def append(self, entry: AuditEntry) -> None:
        self._events.insert_one({
            "adminEmail": entry.admin_email, "role": entry.role, "action": entry.action, "target": entry.target,
            "outcome": entry.outcome.value, "metadata": _storable(entry.metadata),
            "correlationId": entry.correlation_id, "createdAt": entry.created_at,
        })

    def recent(self, limit: int) -> list[AuditEntry]:
        rows = self._events.find({}, {"_id": 0}).sort("createdAt", DESCENDING).limit(limit)
        return [AuditEntry(admin_email=r.get("adminEmail", ""), role=r.get("role", ""), action=r.get("action", ""),
                           target=r.get("target", ""), outcome=Outcome(r.get("outcome", Outcome.SUCCESS.value)),
                           created_at=r["createdAt"], metadata=r.get("metadata") or {},
                           correlation_id=r.get("correlationId") or "") for r in rows]


def _storable(value: Any, depth: int = 0) -> Any:
    """Plain BSON-safe data, bounded in depth and size."""
    if depth > 4:
        return str(value)[:200]
    if isinstance(value, dict):
        return {str(k)[:100]: _storable(v, depth + 1) for k, v in list(value.items())[:50]}
    if isinstance(value, list | tuple | set):
        return [_storable(v, depth + 1) for v in list(value)[:50]]
    if value is None or isinstance(value, bool | int | float | datetime):
        return value
    return str(value)[:500]
