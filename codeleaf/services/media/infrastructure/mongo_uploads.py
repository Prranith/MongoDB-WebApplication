"""Chunked upload sessions and their buffered chunks in MongoDB.

``uploads``       {_id uploadId, scopeKind, scopeId, filename, declaredSize, declaredType, openSize,
                   createdBy, chunks {"<seq>": size}, createdAt, expireAt (TTL, 1 h)}
``upload_chunks`` {uploadId, seq, size, data, expireAt (TTL)}  unique (uploadId, seq)
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Iterator

from bson import Binary
from pymongo import ASCENDING
from pymongo.database import Database

from codeleaf.common.clock import as_utc
from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.media.domain.model import Scope, UploadSession


class MongoUploadSessionRepository:
    def __init__(self, db: Database) -> None:
        self._sessions = db["uploads"]
        ensure_ttl_index(self._sessions)
        ensure_index(self._sessions, [("scopeKind", ASCENDING), ("scopeId", ASCENDING)], name="scope")

    def create(self, session: UploadSession) -> None:
        self._sessions.insert_one({
            "_id": session.id, "scopeKind": session.scope.kind, "scopeId": session.scope.id,
            "filename": session.filename, "declaredSize": session.declared_size,
            "declaredType": session.declared_type, "createdBy": session.created_by, "chunks": {},
            "openSize": session.open_size,
            "expireAt": session.expire_at,
        })

    def get(self, upload_id: str) -> UploadSession | None:
        doc = self._sessions.find_one({"_id": upload_id})
        return _session(doc) if doc else None

    def record_chunk(self, upload_id: str, seq: int, size: int) -> None:
        self._sessions.update_one({"_id": upload_id}, {"$set": {f"chunks.{seq}": size}})

    def delete(self, upload_ids: list[str]) -> None:
        self._sessions.delete_many({"_id": {"$in": upload_ids}})

    def ids_in_scope(self, scope: Scope) -> list[str]:
        query = {"scopeKind": scope.kind, "scopeId": scope.id}
        return [doc["_id"] for doc in self._sessions.find(query, {"_id": 1})]


class MongoChunkStore:
    def __init__(self, db: Database) -> None:
        self._chunks = db["upload_chunks"]
        ensure_ttl_index(self._chunks)
        ensure_index(self._chunks, [("uploadId", ASCENDING), ("seq", ASCENDING)], name="upload_seq", unique=True)

    def put(self, upload_id: str, seq: int, data: bytes, *, expire_at: datetime) -> None:
        self._chunks.update_one({"uploadId": upload_id, "seq": seq},
                                {"$set": {"size": len(data), "data": Binary(data), "expireAt": expire_at}},
                                upsert=True)

    def read(self, upload_id: str) -> Iterator[bytes]:
        seqs = [doc["seq"] for doc in self._chunks.find({"uploadId": upload_id}, {"seq": 1}).sort("seq", ASCENDING)]
        for seq in seqs:  # one chunk in memory at a time
            doc = self._chunks.find_one({"uploadId": upload_id, "seq": seq}, {"data": 1})
            if doc is None:
                raise LookupError(f"Chunk {seq} of upload {upload_id} disappeared")
            yield bytes(doc["data"])

    def delete(self, upload_ids: list[str]) -> None:
        self._chunks.delete_many({"uploadId": {"$in": upload_ids}})


def _session(doc: dict[str, Any]) -> UploadSession:
    expire_at = doc["expireAt"]
    return UploadSession(
        id=doc["_id"], scope=Scope(doc["scopeKind"], doc["scopeId"]), filename=doc.get("filename", "image"),
        declared_size=int(doc["declaredSize"]), declared_type=doc.get("declaredType", ""),
        created_by=doc.get("createdBy", ""),
        expire_at=as_utc(expire_at),
        chunks={int(seq): int(size) for seq, size in (doc.get("chunks") or {}).items()},
        open_size=bool(doc.get("openSize", False)))
