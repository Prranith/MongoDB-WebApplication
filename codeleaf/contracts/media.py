"""Stored images for questions and other owners. Provided by ``services.media``.

Media is generic: every item belongs to a *scope* such as ``("exam", room_id)``.
The service that owns a scope kind registers a :class:`MediaAccessPolicy`
deciding who may upload and view; media itself knows nothing about exams.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from codeleaf.common.security import Principal


@dataclass(frozen=True)
class MediaRef:
    id: str
    url: str
    mime_type: str
    name: str
    size: int
    scope_kind: str
    scope_id: str
    created_at: datetime | None = None


@dataclass(frozen=True)
class MediaContent:
    ref: MediaRef
    content: Iterator[bytes]
    etag: str = ""


class MediaAccessPolicy(Protocol):
    """Who may upload to and view a scope. Whoever may upload may also delete, unless the
    policy defines ``can_delete(principal, scope_id)``."""

    def can_upload(self, principal: Principal, scope_id: str) -> bool: ...

    def can_view(self, principal: Principal, scope_id: str) -> bool: ...


class MediaScopes(Protocol):
    def register(self, scope_kind: str, policy: MediaAccessPolicy) -> None: ...


class MediaLibrary(Protocol):
    def describe(self, media_ids: list[str]) -> dict[str, MediaRef]:
        """Known items among ``media_ids``; unknown ids are omitted."""

    def delete_scope(self, scope_kind: str, scope_id: str) -> int: ...

    def list_scope(self, scope_kind: str, scope_id: str) -> list[MediaRef]:
        """Every live item of a scope, oldest first."""

    def read(self, media_id: str) -> MediaContent | None:
        """An item's bytes for an operator, bypassing scope policies; the caller must
        have authorised the operator itself. None when the item does not exist."""
