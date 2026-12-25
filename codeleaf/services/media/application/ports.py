"""What the media use cases need from storage (one small port per role)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Iterable, Iterator, Mapping, Protocol

from codeleaf.services.media.domain.model import MediaItem, Scope, UploadSession


class BlobStore(Protocol):
    """Image bytes (GridFS bucket ``media``). Each file carries its scope and
    expiry in its metadata, so it can be found even without its item record."""

    def put(self, file_id: str, filename: str, parts: Iterable[bytes], *, metadata: Mapping[str, Any]) -> None:
        """Store the bytes; on failure nothing readable is left behind under ``file_id``."""

    def open(self, file_id: str) -> Iterator[bytes] | None:
        """The bytes as a stream of pieces, or None when there is no such file."""

    def delete(self, file_id: str) -> None:
        """Remove the file; a missing file is not an error."""

    def ids_in_scope(self, scope: Scope) -> list[str]: ...

    def expired_ids(self, now: datetime, *, limit: int) -> list[str]: ...


class MediaItemRepository(Protocol):
    def insert(self, item: MediaItem) -> None: ...

    def get(self, media_id: str) -> MediaItem | None: ...

    def get_many(self, media_ids: list[str]) -> list[MediaItem]: ...

    def delete(self, media_id: str) -> None: ...

    def ids_in_scope(self, scope: Scope) -> list[str]: ...

    def delete_scope(self, scope: Scope) -> int: ...

    def expired_ids(self, now: datetime, *, limit: int) -> list[str]: ...


class UploadSessionRepository(Protocol):
    def create(self, session: UploadSession) -> None: ...

    def get(self, upload_id: str) -> UploadSession | None: ...

    def record_chunk(self, upload_id: str, seq: int, size: int) -> None: ...

    def delete(self, upload_ids: list[str]) -> None: ...

    def ids_in_scope(self, scope: Scope) -> list[str]: ...


class ChunkStore(Protocol):
    def put(self, upload_id: str, seq: int, data: bytes, *, expire_at: datetime) -> None:
        """Store (or replace, for a retried chunk) one chunk."""

    def read(self, upload_id: str) -> Iterator[bytes]:
        """The chunks' bytes in sequence order, loaded one at a time."""

    def delete(self, upload_ids: list[str]) -> None: ...
