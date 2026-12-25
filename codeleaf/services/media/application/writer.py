"""Turns a stream of bytes into a stored, recorded media item.

Shared by direct and chunked uploads, so both apply the same rules: the type
comes from the magic bytes, the size is capped while streaming, and a failed
write leaves no blob behind.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Iterable

from codeleaf.common.clock import Clock
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.ids import new_id
from codeleaf.services.media.application.ports import BlobStore, MediaItemRepository
from codeleaf.services.media.domain.formats import SNIFF_BYTES, sniff
from codeleaf.services.media.domain.model import ByteMeter, MediaItem, Scope, UploadLimits, peek

UNSUPPORTED_TYPE = "Only PNG, JPEG, GIF or WebP images are allowed"


class MediaWriter:
    def __init__(self, blobs: BlobStore, items: MediaItemRepository, clock: Clock, *, limits: UploadLimits,
                 retention: timedelta) -> None:
        self._blobs = blobs
        self._items = items
        self._clock = clock
        self._limits = limits
        self._retention = retention

    def write(self, scope: Scope, filename: str, created_by: str, parts: Iterable[bytes]) -> MediaItem:
        head, stream = peek(parts, SNIFF_BYTES)
        if not head:
            raise ValidationFailed("The file is empty")
        mime_type = sniff(head)
        if mime_type is None:
            raise ValidationFailed(UNSUPPORTED_TYPE)

        media_id = new_id()
        now = self._clock.now()
        expire_at = now + self._retention
        meter = ByteMeter(self._limits.max_item_bytes)
        try:
            self._blobs.put(media_id, filename, meter.wrap(stream), metadata={
                "scopeKind": scope.kind, "scopeId": scope.id, "mimeType": mime_type, "expireAt": expire_at})
            item = MediaItem(id=media_id, scope=scope, name=filename, mime_type=mime_type, size=meter.size,
                             sha256=meter.sha256, created_by=created_by, created_at=now, expire_at=expire_at)
            self._items.insert(item)
        except BaseException:
            self._blobs.delete(media_id)
            raise
        return item
