"""Item metadata in MongoDB.

``items`` {_id mediaId, scopeKind, scopeId, name, mimeType, size, sha256,
createdBy, createdAt, expireAt (TTL)}
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pymongo import ASCENDING
from pymongo.database import Database

from codeleaf.common.clock import as_utc
from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.media.domain.model import MediaItem, Scope


class MongoMediaItemRepository:
    def __init__(self, db: Database) -> None:
        self._items = db["items"]
        ensure_ttl_index(self._items)
        ensure_index(self._items, [("scopeKind", ASCENDING), ("scopeId", ASCENDING)], name="scope")

    def insert(self, item: MediaItem) -> None:
        self._items.insert_one({
            "_id": item.id, "scopeKind": item.scope.kind, "scopeId": item.scope.id, "name": item.name,
            "mimeType": item.mime_type, "size": item.size, "sha256": item.sha256, "createdBy": item.created_by,
            "createdAt": item.created_at, "expireAt": item.expire_at,
        })

    def get(self, media_id: str) -> MediaItem | None:
        doc = self._items.find_one({"_id": media_id})
        return _item(doc) if doc else None

    def get_many(self, media_ids: list[str]) -> list[MediaItem]:
        if not media_ids:
            return []
        return [_item(doc) for doc in self._items.find({"_id": {"$in": media_ids}})]

    def delete(self, media_id: str) -> None:
        self._items.delete_one({"_id": media_id})

    def ids_in_scope(self, scope: Scope) -> list[str]:
        return [doc["_id"] for doc in self._items.find(_scope(scope), {"_id": 1})]

    def delete_scope(self, scope: Scope) -> int:
        return self._items.delete_many(_scope(scope)).deleted_count

    def expired_ids(self, now: datetime, *, limit: int) -> list[str]:
        return [doc["_id"] for doc in self._items.find({"expireAt": {"$lte": now}}, {"_id": 1}).limit(limit)]


def _scope(scope: Scope) -> dict[str, str]:
    return {"scopeKind": scope.kind, "scopeId": scope.id}


def _item(doc: dict[str, Any]) -> MediaItem:
    return MediaItem(id=doc["_id"], scope=Scope(doc["scopeKind"], doc["scopeId"]), name=doc.get("name", "image"),
                     mime_type=doc["mimeType"], size=int(doc.get("size", 0)), sha256=doc.get("sha256", ""),
                     created_by=doc.get("createdBy", ""), created_at=as_utc(doc["createdAt"]),
                     expire_at=as_utc(doc["expireAt"]))
