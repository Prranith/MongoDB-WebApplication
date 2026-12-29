"""Sessions in the ``sessions`` collection.

``{_id: sha256(token), userId, createdAt, lastSeenAt, expiresAt, ip, userAgent}``;
``expiresAt`` carries a TTL index so expired sessions disappear on their own.

Two adapters share the collection: :class:`MongoSessionRepository`
(``SessionRepository``, the write path) and :class:`MongoSessionActivity`
(``SessionActivity``, the operators' read model). :func:`prepare_sessions`
creates the indexes once.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pymongo import ASCENDING, DESCENDING
from pymongo.collection import Collection

from codeleaf.common.persistence.mongo import ensure_index
from codeleaf.services.identity.domain.model import Session
from codeleaf.services.identity.infrastructure.mongo_support import aware, user_ref


def prepare_sessions(collection: Collection) -> Collection:
    """Create the ``sessions`` indexes (idempotent) and return the collection."""
    ensure_index(collection, [("expiresAt", ASCENDING)], expireAfterSeconds=0)
    ensure_index(collection, [("userId", ASCENDING)], name="user")
    return collection


class MongoSessionRepository:
    """``SessionRepository``."""

    def __init__(self, collection: Collection) -> None:
        self._sessions = collection

    def create(self, session: Session) -> None:
        self._sessions.insert_one({"_id": session.id, "userId": user_ref(session.user_id),
                                   "createdAt": session.created_at, "lastSeenAt": session.last_seen_at,
                                   "expiresAt": session.expires_at, "ip": session.ip,
                                   "userAgent": session.user_agent})

    def get(self, session_id: str) -> Session | None:
        doc = self._sessions.find_one({"_id": session_id})
        return _to_session(doc) if doc else None

    def touch(self, session_id: str, at: datetime) -> None:
        self._sessions.update_one({"_id": session_id}, {"$set": {"lastSeenAt": at}})

    def delete(self, session_id: str) -> Session | None:
        doc = self._sessions.find_one_and_delete({"_id": session_id})
        return _to_session(doc) if doc else None

    def delete_for_user(self, user_id: str, *, keep: str | None = None) -> list[str]:
        query: dict[str, Any] = {"userId": user_ref(user_id)}
        if keep:
            query["_id"] = {"$ne": keep}
        ids = [doc["_id"] for doc in self._sessions.find(query, {"_id": 1})]
        if ids:
            self._sessions.delete_many({"_id": {"$in": ids}})
        return ids


class MongoSessionActivity:
    """``SessionActivity``."""

    def __init__(self, collection: Collection) -> None:
        self._sessions = collection

    def list_for_user(self, user_id: str) -> list[Session]:
        cursor = self._sessions.find({"userId": user_ref(user_id)}).sort("lastSeenAt", DESCENDING).limit(50)
        return [_to_session(doc) for doc in cursor]

    def count_active(self, now: datetime) -> int:
        return self._sessions.count_documents({"expiresAt": {"$gt": now}})

    def activity_for_users(self, user_ids: list[str], now: datetime) -> dict[str, tuple[int, datetime | None]]:
        refs = [user_ref(u) for u in dict.fromkeys(user_ids) if u]
        if not refs:
            return {}
        found: dict[str, tuple[int, datetime | None]] = {}
        for doc in self._sessions.find({"userId": {"$in": refs}, "expiresAt": {"$gt": now}},
                                       {"userId": 1, "lastSeenAt": 1}):
            key = str(doc.get("userId") or "")
            count, last = found.get(key, (0, None))
            seen = aware(doc.get("lastSeenAt"))
            found[key] = (count + 1, max(last, seen) if last and seen else (seen or last))
        return found

    def count_seen_since(self, since: datetime) -> int:
        return len(self._sessions.distinct("userId", {"lastSeenAt": {"$gt": since}}))

    def users_seen_since(self, since: datetime, *, limit: int) -> list[str]:
        found = self._sessions.distinct("userId", {"lastSeenAt": {"$gt": since}})
        return [str(user_id) for user_id in found[:limit] if user_id]


def _to_session(doc: dict[str, Any]) -> Session:
    created = aware(doc.get("createdAt"))
    return Session(id=doc["_id"], user_id=str(doc.get("userId") or ""), created_at=created,
                   last_seen_at=aware(doc.get("lastSeenAt")) or created, expires_at=aware(doc["expiresAt"]),
                   ip=str(doc.get("ip") or ""), user_agent=str(doc.get("userAgent") or ""))
