"""Accounts in the ``users`` collection.

The document shape is kept exactly as the previous application wrote it, so
existing production accounts keep working::

    {email, name, college, passwordHash, providers, status, emailVerified,
     avatar, cover, phone, bio, links: [{label, url}],
     preferences: {emailNotifications, assessmentReminders, profileVisibility},
     createdAt, updatedAt}

Two adapters share the collection: :class:`MongoUserRepository` (``UserRepository``,
the account write path) and :class:`MongoUserSearch` (``UserSearch``, the read
model). :func:`prepare_users` creates the indexes once.
"""

from __future__ import annotations

import re
from dataclasses import asdict
from datetime import datetime
from typing import Any

from pymongo import ASCENDING, DESCENDING, ReturnDocument
from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError

from codeleaf.common.persistence.mongo import ensure_index
from codeleaf.services.identity.application.ports import UserQuestion
from codeleaf.services.identity.domain.errors import AccountExists
from codeleaf.services.identity.domain.model import Link, NewUser, Preferences, ProfileVisibility, User, UserStatus
from codeleaf.services.identity.infrastructure.mongo_support import aware, object_id

_SEARCH_FIELDS = ("name", "college", "bio")
#: Sort name -> (field, direction). Ids grow with time, so they stand for the creation order.
_SORTS = {"newest": ("_id", DESCENDING), "oldest": ("_id", ASCENDING), "name": ("name", ASCENDING),
          "email": ("email", ASCENDING)}
# Search results never carry secrets or large images beyond the avatar.
_LIST_PROJECTION = {"passwordHash": 0, "cover": 0}


def prepare_users(collection: Collection) -> Collection:
    """Create the ``users`` indexes (idempotent) and return the collection."""
    # Same key and options as the existing index, so no conflict in production.
    ensure_index(collection, [("email", ASCENDING)], unique=True, sparse=True)
    ensure_index(collection, [("status", ASCENDING)], name="status")
    ensure_index(collection, [("createdAt", DESCENDING)], name="created_desc")
    ensure_index(collection, [("name", ASCENDING), ("_id", ASCENDING)], name="name")
    return collection


class MongoUserRepository:
    """``UserRepository``: accounts by id or email, and their writes."""

    def __init__(self, collection: Collection) -> None:
        self._users = collection

    def get(self, user_id: str) -> User | None:
        oid = object_id(user_id)
        doc = self._users.find_one({"_id": oid}) if oid else None
        return _to_user(doc) if doc else None

    def find_by_email(self, email: str) -> User | None:
        doc = self._users.find_one({"email": email}) if email else None
        return _to_user(doc) if doc else None

    def exists(self, email: str) -> bool:
        return self._users.count_documents({"email": email}, limit=1) > 0

    def create(self, new_user: NewUser, now: datetime) -> User:
        doc = {"email": new_user.email, "name": new_user.name, "college": new_user.college,
               "passwordHash": new_user.password_hash, "providers": ["password"], "status": UserStatus.ACTIVE.value,
               "emailVerified": True, "createdAt": now, "updatedAt": now}
        try:
            result = self._users.insert_one(doc)
        except DuplicateKeyError as exc:
            raise AccountExists("An account with this email already exists.") from exc
        doc["_id"] = result.inserted_id
        return _to_user(doc)

    def update_profile(self, user_id: str, changes: dict[str, Any], now: datetime) -> User | None:
        fields = {key: _to_field(key, value) for key, value in changes.items()}
        return self._update(user_id, {**fields, "updatedAt": now})

    def set_password(self, user_id: str, password_hash: str, now: datetime) -> bool:
        oid = object_id(user_id)
        if oid is None:
            return False
        result = self._users.update_one({"_id": oid}, {"$set": {"passwordHash": password_hash, "updatedAt": now}})
        return result.matched_count == 1

    def set_email_verified(self, user_id: str, verified: bool, now: datetime) -> User | None:
        return self._update(user_id, {"emailVerified": verified, "updatedAt": now})

    def set_status(self, user_id: str, status: UserStatus, now: datetime) -> User | None:
        return self._update(user_id, {"status": status.value, "updatedAt": now})

    def delete(self, user_id: str) -> bool:
        oid = object_id(user_id)
        return bool(oid and self._users.delete_one({"_id": oid}).deleted_count)

    def _update(self, user_id: str, fields: dict[str, Any]) -> User | None:
        oid = object_id(user_id)
        if oid is None:
            return None
        doc = self._users.find_one_and_update({"_id": oid}, {"$set": fields}, return_document=ReturnDocument.AFTER)
        return _to_user(doc) if doc else None


class MongoUserSearch:
    """``UserSearch``: case-insensitive substring search, id-ordered for cursor paging."""

    def __init__(self, collection: Collection) -> None:
        self._users = collection

    def search(self, text: str, *, after: str | None, limit: int, status: UserStatus | None = UserStatus.ACTIVE,
               match_email: bool = False, newest_first: bool = False) -> list[User]:
        query: dict[str, Any] = {}
        if status is not None:
            query["status"] = status.value
        if text:
            pattern = re.compile(re.escape(text), re.IGNORECASE)
            fields = (*_SEARCH_FIELDS, "email") if match_email else _SEARCH_FIELDS
            query["$or"] = [{field: pattern} for field in fields]
        after_id = object_id(after) if after else None
        if after_id is not None:
            query["_id"] = {"$lt" if newest_first else "$gt": after_id}
        order = DESCENDING if newest_first else ASCENDING
        cursor = self._users.find(query, _LIST_PROJECTION).sort("_id", order).limit(limit)
        return [_to_user(doc) for doc in cursor]

    def find(self, question: UserQuestion, *, after: tuple[str, str] | None, limit: int) -> list[User]:
        field, order = _SORTS[question.sort]
        conditions = self._conditions(question)
        after_id = object_id(after[1]) if after else None
        if after and after_id is not None:
            step = "$gt" if order == ASCENDING else "$lt"
            conditions.append({"_id": {step: after_id}} if field == "_id" else {
                "$or": [{field: {step: after[0]}}, {field: after[0], "_id": {step: after_id}}]})
        keys = [("_id", order)] if field == "_id" else [(field, order), ("_id", order)]
        rows = self._users.find({"$and": conditions} if conditions else {}, _LIST_PROJECTION).sort(keys).limit(limit)
        return [_to_user(doc) for doc in rows]

    def count_matching(self, question: UserQuestion, *, limit: int) -> int:
        conditions = self._conditions(question)
        return self._users.count_documents({"$and": conditions} if conditions else {}, limit=limit)

    @staticmethod
    def _conditions(question: UserQuestion) -> list[dict[str, Any]]:
        conditions: list[dict[str, Any]] = []
        if question.status is not None:
            conditions.append({"status": question.status.value})
        if question.verified is not None:
            conditions.append({"emailVerified": True if question.verified else {"$ne": True}})
        if question.college:
            conditions.append({"college": re.compile(f"^{re.escape(question.college)}$", re.IGNORECASE)})
        if question.created_after:
            conditions.append({"createdAt": {"$gte": question.created_after}})
        if question.created_before:
            conditions.append({"createdAt": {"$lt": question.created_before}})
        if question.among is not None:
            conditions.append({"_id": {"$in": [oid for oid in map(object_id, question.among) if oid is not None]}})
        if question.text:
            pattern = re.compile(re.escape(question.text), re.IGNORECASE)
            conditions.append({"$or": [{field: pattern} for field in (*_SEARCH_FIELDS, "email")]})
        return conditions

    def get_many(self, user_ids: list[str]) -> dict[str, User]:
        """List projection, like :meth:`search`: no password hash or cover image."""
        oids = [oid for oid in (object_id(u) for u in user_ids) if oid is not None]
        if not oids:
            return {}
        return {str(doc["_id"]): _to_user(doc)
                for doc in self._users.find({"_id": {"$in": oids}}, _LIST_PROJECTION)}

    def count(self, status: UserStatus | None = None) -> int:
        return self._users.count_documents({"status": status.value} if status else {})

    def count_created_since(self, since: datetime) -> int:
        return self._users.count_documents({"createdAt": {"$gt": since}})


def _to_field(key: str, value: Any) -> Any:
    if key == "links":
        return [asdict(link) for link in value]
    if key == "preferences":
        return {"emailNotifications": value.email_notifications, "assessmentReminders": value.assessment_reminders,
                "profileVisibility": value.profile_visibility.value}
    return value


def _to_user(doc: dict[str, Any]) -> User:
    prefs = doc.get("preferences") if isinstance(doc.get("preferences"), dict) else {}
    visibility = ProfileVisibility.PUBLIC if prefs.get("profileVisibility") == "public" else ProfileVisibility.MEMBERS
    links = tuple(Link(label=str(item.get("label") or "Website")[:40], url=str(item.get("url") or ""))
                  for item in doc.get("links") or [] if isinstance(item, dict) and item.get("url"))
    return User(
        id=str(doc["_id"]),
        email=str(doc.get("email") or ""),
        name=str(doc.get("name") or ""),
        password_hash=str(doc.get("passwordHash") or ""),
        status=UserStatus.parse(doc.get("status")),
        email_verified=bool(doc.get("emailVerified", False)),
        college=str(doc.get("college") or ""),
        avatar=str(doc.get("avatar") or ""),
        cover=str(doc.get("cover") or ""),
        phone=str(doc.get("phone") or ""),
        bio=str(doc.get("bio") or ""),
        links=links,
        preferences=Preferences(email_notifications=bool(prefs.get("emailNotifications", True)),
                                assessment_reminders=bool(prefs.get("assessmentReminders", True)),
                                profile_visibility=visibility),
        providers=tuple(sorted(doc.get("providers") or ["password"])),
        created_at=aware(doc.get("createdAt")),
        updated_at=aware(doc.get("updatedAt")),
    )
