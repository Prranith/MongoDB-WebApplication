"""Image bytes in the GridFS bucket ``media`` (``media.files`` + ``media.chunks``).

Two interchangeable writers share the standard GridFS layout, so either can
read, find and delete what the other stored:

* :class:`GridFsBlobStore` writes through the ``gridfs`` driver (real MongoDB);
* :class:`DocumentBlobStore` writes the same documents directly, for the
  in-memory database used in development and tests (``gridfs`` rejects it).

Deletion and queries go straight to the two collections, which also removes
chunks orphaned by an interrupted write.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Iterable, Iterator, Mapping

from bson import Binary
from gridfs import GridFSBucket
from gridfs.errors import NoFile
from pymongo import ASCENDING
from pymongo.database import Database

from codeleaf.common.clock import Clock
from codeleaf.common.persistence.mongo import ensure_index
from codeleaf.services.media.domain.model import Scope

BUCKET = "media"
CHUNK_SIZE = 255 * 1024  # the GridFS default


class GridFsLayout:
    """Queries and deletion over the GridFS collections (shared by both writers)."""

    def __init__(self, db: Database, bucket: str = BUCKET) -> None:
        self._db = db
        self._bucket_name = bucket
        self._files = db[f"{bucket}.files"]
        self._chunks = db[f"{bucket}.chunks"]
        ensure_index(self._chunks, [("files_id", ASCENDING), ("n", ASCENDING)], name="files_id_1_n_1", unique=True)
        ensure_index(self._files, [("metadata.expireAt", ASCENDING)], name="metadata_expire_at")
        ensure_index(self._files, [("metadata.scopeKind", ASCENDING), ("metadata.scopeId", ASCENDING)],
                     name="metadata_scope")

    def delete(self, file_id: str) -> None:
        self._chunks.delete_many({"files_id": file_id})
        self._files.delete_one({"_id": file_id})

    def ids_in_scope(self, scope: Scope) -> list[str]:
        query = {"metadata.scopeKind": scope.kind, "metadata.scopeId": scope.id}
        return [doc["_id"] for doc in self._files.find(query, {"_id": 1})]

    def expired_ids(self, now: datetime, *, limit: int) -> list[str]:
        return [doc["_id"] for doc in self._files.find({"metadata.expireAt": {"$lte": now}}, {"_id": 1}).limit(limit)]


class DocumentBlobStore(GridFsLayout):
    def __init__(self, db: Database, clock: Clock, bucket: str = BUCKET) -> None:
        super().__init__(db, bucket)
        self._clock = clock

    def put(self, file_id: str, filename: str, parts: Iterable[bytes], *, metadata: Mapping[str, Any]) -> None:
        buffer = bytearray()
        length = 0
        index = 0
        for part in parts:
            buffer.extend(part)
            length += len(part)
            while len(buffer) >= CHUNK_SIZE:
                self._write_chunk(file_id, index, bytes(buffer[:CHUNK_SIZE]))
                del buffer[:CHUNK_SIZE]
                index += 1
        if buffer:
            self._write_chunk(file_id, index, bytes(buffer))
        # The files document is written last: it is what makes the file visible.
        self._files.insert_one({"_id": file_id, "length": length, "chunkSize": CHUNK_SIZE,
                                "uploadDate": self._clock.now(), "filename": filename,
                                "metadata": dict(metadata)})

    def open(self, file_id: str) -> Iterator[bytes] | None:
        if self._files.count_documents({"_id": file_id}, limit=1) == 0:
            return None
        return self._stream(file_id)

    def _stream(self, file_id: str) -> Iterator[bytes]:
        for doc in self._chunks.find({"files_id": file_id}, {"data": 1}).sort("n", ASCENDING):
            yield bytes(doc["data"])

    def _write_chunk(self, file_id: str, index: int, data: bytes) -> None:
        self._chunks.insert_one({"files_id": file_id, "n": index, "data": Binary(data)})


class GridFsBlobStore(GridFsLayout):
    def __init__(self, db: Database, bucket: str = BUCKET) -> None:
        super().__init__(db, bucket)
        self._bucket = GridFSBucket(db, bucket_name=bucket, chunk_size_bytes=CHUNK_SIZE)

    def put(self, file_id: str, filename: str, parts: Iterable[bytes], *, metadata: Mapping[str, Any]) -> None:
        stream = self._bucket.open_upload_stream_with_id(file_id, filename, metadata=dict(metadata))
        try:
            for part in parts:
                stream.write(part)
        except BaseException:
            stream.abort()
            raise
        stream.close()

    def open(self, file_id: str) -> Iterator[bytes] | None:
        try:
            grid_out = self._bucket.open_download_stream(file_id)
        except NoFile:
            return None
        return _read_chunks(grid_out)


def _read_chunks(grid_out: Any) -> Iterator[bytes]:
    try:
        while True:
            piece = grid_out.readchunk()
            if not piece:
                return
            yield piece
    finally:
        grid_out.close()
