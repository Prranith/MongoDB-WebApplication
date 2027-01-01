"""Reading and removing stored media. :class:`MediaLibraryService` implements
:class:`codeleaf.contracts.media.MediaLibrary`."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Iterator

from codeleaf.common.clock import Clock
from codeleaf.common.errors import NotFound
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ExamPurged
from codeleaf.contracts.media import MediaContent, MediaRef
from codeleaf.services.media.application.policies import PolicyRegistry
from codeleaf.services.media.application.ports import BlobStore, MediaItemRepository
from codeleaf.services.media.domain.model import MediaItem, Scope, is_well_formed_id

EXAM_SCOPE = "exam"


@dataclass(frozen=True)
class MediaDownload:
    item: MediaItem
    content: Iterator[bytes]


class MediaLibraryService:
    def __init__(self, policies: PolicyRegistry, items: MediaItemRepository, blobs: BlobStore, clock: Clock, *,
                 on_scope_deleted: Callable[[Scope], None] = lambda scope: None) -> None:
        self._policies = policies
        self._items = items
        self._blobs = blobs
        self._clock = clock
        self._on_scope_deleted = on_scope_deleted

    # MediaLibrary -------------------------------------------------------------
    def describe(self, media_ids: list[str]) -> dict[str, MediaRef]:
        wanted = [mid for mid in dict.fromkeys(media_ids) if is_well_formed_id(mid)]
        now = self._clock.now()
        return {item.id: item.ref() for item in self._items.get_many(wanted) if item.is_live(now)}

    def delete_scope(self, scope_kind: str, scope_id: str) -> int:
        """Remove every item, file and pending upload of a scope. Idempotent."""
        scope = Scope(scope_kind, scope_id)
        media_ids = set(self._items.ids_in_scope(scope)) | set(self._blobs.ids_in_scope(scope))
        for media_id in media_ids:
            self._blobs.delete(media_id)
        self._items.delete_scope(scope)
        self._on_scope_deleted(scope)
        return len(media_ids)

    def list_scope(self, scope_kind: str, scope_id: str) -> list[MediaRef]:
        scope = Scope(scope_kind, scope_id)
        now = self._clock.now()
        items = [item for item in self._items.get_many(self._items.ids_in_scope(scope)) if item.is_live(now)]
        return [item.ref() for item in sorted(items, key=lambda i: (i.created_at, i.id))]

    def read(self, media_id: str) -> MediaContent | None:
        """For operators (the admin console authorises them itself): no scope policy check."""
        item = self._live_item(media_id)
        content = self._blobs.open(item.id) if item is not None else None
        if item is None or content is None:
            return None
        return MediaContent(ref=item.ref(), content=content, etag=item.sha256)

    # Use cases behind the HTTP API ----------------------------------------------
    def download(self, principal: Principal, media_id: str) -> MediaDownload:
        item = self._live_item(media_id)
        if item is None:
            raise NotFound("Image not found")
        self._policies.ensure_can_view(principal, item.scope)
        content = self._blobs.open(item.id)
        if content is None:
            raise NotFound("Image not found")
        return MediaDownload(item=item, content=content)

    def delete(self, principal: Principal, media_id: str) -> None:
        item = self._items.get(media_id) if is_well_formed_id(media_id) else None
        if item is None:
            return  # already gone (deleted twice or expired): idempotent
        self._policies.ensure_can_delete(principal, item.scope)
        self._blobs.delete(item.id)
        self._items.delete(item.id)

    # Reactions to other services' events --------------------------------------
    def on_exam_purged(self, event: ExamPurged) -> None:
        self.delete_scope(EXAM_SCOPE, event.room_id)

    def _live_item(self, media_id: str) -> MediaItem | None:
        if not is_well_formed_id(media_id):
            return None
        item = self._items.get(media_id)
        return item if item is not None and item.is_live(self._clock.now()) else None
