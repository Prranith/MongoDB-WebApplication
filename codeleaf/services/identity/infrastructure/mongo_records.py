"""Short-lived identity records: pending sign-ups, password resets, audit events.

Index setup lives in idempotent ``prepare_*`` functions that the composition
root calls once (like :func:`prepare_users`), so building an adapter does no
database work.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from pymongo import ASCENDING, DESCENDING, ReturnDocument
from pymongo.collection import Collection

from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.identity.domain.model import AuthEvent, AuthEventKind, PasswordReset, PendingSignup
from codeleaf.services.identity.infrastructure.mongo_support import aware, user_ref


def prepare_pending_signups(collection: Collection) -> Collection:
    """Create the ``pending_signups`` indexes (idempotent) and return the collection."""
    ensure_index(collection, [("email", ASCENDING)], unique=True)
    ensure_index(collection, [("expiresAt", ASCENDING)], expireAfterSeconds=0)
    return collection


def prepare_password_resets(collection: Collection) -> Collection:
    """Create the ``password_resets`` indexes (idempotent) and return the collection."""
    ensure_index(collection, [("expiresAt", ASCENDING)], expireAfterSeconds=0)
    ensure_index(collection, [("tokenHash", ASCENDING)], name="token_hash")
    ensure_index(collection, [("email", ASCENDING)], name="email")
    return collection


def prepare_auth_events(collection: Collection) -> Collection:
    """Create the ``auth_events`` indexes (idempotent) and return the collection.

    Retention is enforced by the ``expireAt`` TTL index; each event carries its own
    ``expireAt`` computed from the adapter's ``retention``.
    """
    ensure_ttl_index(collection)
    ensure_index(collection, [("createdAt", DESCENDING)], name="created_desc")
    ensure_index(collection, [("userId", ASCENDING), ("createdAt", DESCENDING)], name="user_created")
    return collection


class MongoPendingSignupRepository:
    """``pending_signups``: {email (unique), name, college, passwordHash, otpHash,
    attempts, createdAt, expiresAt (TTL)}."""

    def __init__(self, collection: Collection) -> None:
        self._pending = collection

    def get(self, email: str) -> PendingSignup | None:
        doc = self._pending.find_one({"email": email}) if email else None
        if not doc:
            return None
        return PendingSignup(email=doc["email"], name=str(doc.get("name") or ""), college=str(doc.get("college") or ""),
                             password_hash=str(doc.get("passwordHash") or ""), otp_hash=str(doc.get("otpHash") or ""),
                             attempts=int(doc.get("attempts") or 0), created_at=aware(doc.get("createdAt")),
                             expires_at=aware(doc.get("expiresAt")))

    def save(self, pending: PendingSignup) -> None:
        self._pending.replace_one({"email": pending.email}, {
            "email": pending.email, "name": pending.name, "college": pending.college,
            "passwordHash": pending.password_hash, "otpHash": pending.otp_hash, "attempts": pending.attempts,
            "createdAt": pending.created_at, "expiresAt": pending.expires_at}, upsert=True)

    def record_failed_attempt(self, email: str) -> None:
        self._pending.update_one({"email": email}, {"$inc": {"attempts": 1}})

    def delete(self, email: str) -> None:
        self._pending.delete_many({"email": email})

    def count(self) -> int:
        return self._pending.count_documents({})


class MongoPasswordResetRepository:
    """``password_resets``: {email, tokenHash, createdAt, expiresAt (TTL), used, usedAt}."""

    def __init__(self, collection: Collection) -> None:
        self._resets = collection

    def replace_for(self, reset: PasswordReset) -> None:
        self._resets.delete_many({"email": reset.email})
        self._resets.insert_one({"email": reset.email, "tokenHash": reset.token_hash, "createdAt": reset.created_at,
                                 "expiresAt": reset.expires_at, "used": False})

    def consume(self, token_hash: str, now: datetime) -> PasswordReset | None:
        # Looked up by the token's own digest: a token only ever opens its own record.
        doc = self._resets.find_one_and_update(
            {"tokenHash": token_hash, "used": False, "expiresAt": {"$gt": now}},
            {"$set": {"used": True, "usedAt": now}}, return_document=ReturnDocument.AFTER)
        if not doc:
            return None
        return PasswordReset(email=doc["email"], token_hash=doc["tokenHash"], created_at=aware(doc.get("createdAt")),
                             expires_at=aware(doc.get("expiresAt")), used=True)

    def delete_for(self, email: str) -> None:
        self._resets.delete_many({"email": email})


class MongoAuthEventLog:
    """``auth_events``: {kind, userId, success, reason, ip, userAgent, createdAt, expireAt (TTL)}."""

    def __init__(self, collection: Collection, *, retention: timedelta) -> None:
        self._events = collection
        self._retention = retention

    def record(self, event: AuthEvent) -> None:
        self._events.insert_one({
            "kind": event.kind.value, "userId": user_ref(event.user_id) if event.user_id else None,
            "success": event.success, "reason": event.reason, "ip": event.ip, "userAgent": event.user_agent,
            "createdAt": event.created_at, "expireAt": event.created_at + self._retention})

    def recent(self, *, limit: int, user_id: str | None = None, until: datetime | None = None,
               since: datetime | None = None, kind: str = "", success: bool | None = None) -> list[AuthEvent]:
        query: dict[str, Any] = {"userId": user_ref(user_id)} if user_id else {}
        window = {op: at for op, at in (("$lte", until), ("$gte", since)) if at is not None}
        if window:
            query["createdAt"] = window
        if kind:
            query["kind"] = kind
        if success is not None:
            query["success"] = success
        cursor = self._events.find(query).sort([("createdAt", DESCENDING), ("_id", DESCENDING)]).limit(limit)
        return [_to_event(doc) for doc in cursor]


def _to_event(doc: dict[str, Any]) -> AuthEvent:
    try:
        kind = AuthEventKind(doc.get("kind"))
    except ValueError:
        kind = AuthEventKind.LOGIN
    return AuthEvent(kind=kind, created_at=aware(doc.get("createdAt")),
                     user_id=str(doc["userId"]) if doc.get("userId") else None, success=bool(doc.get("success")),
                     reason=str(doc.get("reason") or ""), ip=str(doc.get("ip") or ""),
                     user_agent=str(doc.get("userAgent") or ""), id=str(doc.get("_id") or ""))
