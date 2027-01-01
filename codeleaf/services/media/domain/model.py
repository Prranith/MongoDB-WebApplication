"""Media domain: scopes, items, upload sessions and limits. Pure Python."""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Iterable, Iterator, Mapping

from codeleaf.common.errors import PayloadTooLarge, ValidationFailed
from codeleaf.contracts.media import MediaRef

URL_PREFIX = "/api/v1/media"
MB = 1024 * 1024

_SCOPE_KIND = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
_SCOPE_ID = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_ID = re.compile(r"^[0-9a-f]{32}$")
_UNSAFE_NAME = re.compile(r"[\x00-\x1f\x7f\"\\/]")


@dataclass(frozen=True)
class UploadLimits:
    max_item_bytes: int = 30 * MB      # one stored image
    chunk_bytes: int = 2 * MB          # one chunk, and one direct (single-request) upload

    def max_chunks(self, size: int) -> int:
        return max(1, math.ceil(size / self.chunk_bytes))


@dataclass(frozen=True)
class Scope:
    """Who owns an item, e.g. ``Scope("exam", "12345678901")``."""

    kind: str
    id: str

    @classmethod
    def parse(cls, kind: str, scope_id: str) -> "Scope":
        kind, scope_id = (kind or "").strip(), (scope_id or "").strip()
        if not _SCOPE_KIND.match(kind):
            raise ValidationFailed("scopeKind is not valid")
        if not _SCOPE_ID.match(scope_id):
            raise ValidationFailed("scopeId is not valid")
        return cls(kind, scope_id)


def is_well_formed_id(value: str) -> bool:
    return bool(_ID.match(value or ""))


def safe_filename(name: str | None, default: str = "image") -> str:
    """The last path segment without control characters or quotes, at most 200 characters."""
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    cleaned = _UNSAFE_NAME.sub("", base).strip()
    return cleaned[:200] or default


@dataclass(frozen=True)
class MediaItem:
    id: str
    scope: Scope
    name: str
    mime_type: str
    size: int
    sha256: str
    created_by: str
    created_at: datetime
    expire_at: datetime

    def is_live(self, now: datetime) -> bool:
        return self.expire_at > now

    def ref(self) -> MediaRef:
        return MediaRef(id=self.id, url=f"{URL_PREFIX}/{self.id}", mime_type=self.mime_type, name=self.name,
                        size=self.size, scope_kind=self.scope.kind, scope_id=self.scope.id,
                        created_at=self.created_at)


@dataclass(frozen=True)
class UploadSession:
    id: str
    scope: Scope
    filename: str
    declared_size: int
    declared_type: str
    created_by: str
    expire_at: datetime
    chunks: Mapping[int, int] = field(default_factory=dict)  # seq -> size received
    open_size: bool = False   # size not declared up front: any total up to the limit completes

    def is_live(self, now: datetime) -> bool:
        return self.expire_at > now

    def bytes_received(self, *, excluding: int | None = None) -> int:
        return sum(size for seq, size in self.chunks.items() if seq != excluding)

    def size_matches(self) -> bool:
        received = self.bytes_received()
        return 0 < received <= self.declared_size if self.open_size else received == self.declared_size

    def missing_for(self, total_chunks: int) -> bool:
        return set(self.chunks) != set(range(total_chunks))


class ByteMeter:
    """Counts and hashes bytes flowing through it; refuses more than ``limit``."""

    def __init__(self, limit: int) -> None:
        self._limit = limit
        self._digest = hashlib.sha256()
        self.size = 0

    def wrap(self, parts: Iterable[bytes]) -> Iterator[bytes]:
        for part in parts:
            if not part:
                continue
            self.size += len(part)
            if self.size > self._limit:
                raise PayloadTooLarge(f"Images must be {self._limit // MB} MB or smaller")
            self._digest.update(part)
            yield part

    @property
    def sha256(self) -> str:
        return self._digest.hexdigest()


def peek(parts: Iterable[bytes], count: int) -> tuple[bytes, Iterator[bytes]]:
    """The first ``count`` bytes of a stream of parts, and the full stream again."""
    iterator = iter(parts)
    buffered: list[bytes] = []
    head = b""
    while len(head) < count:
        part = next(iterator, None)
        if part is None:
            break
        buffered.append(part)
        head += part

    def replay() -> Iterator[bytes]:
        yield from buffered
        yield from iterator

    return head[:count], replay()
