"""Cursor pagination helpers.

List endpoints respond with :class:`codeleaf.common.http.schema.PageOut`.
Cursors are opaque, URL-safe strings to clients.
"""

from __future__ import annotations

import base64
import json
from collections.abc import Callable, Sequence
from typing import Any, TypeVar

from codeleaf.common.errors import ValidationFailed

T = TypeVar("T")

DEFAULT_LIMIT = 50
MAX_LIMIT = 1000


def encode_cursor(values: dict[str, Any]) -> str:
    raw = json.dumps(values, separators=(",", ":"), default=str).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str | None) -> dict[str, Any] | None:
    if not cursor:
        return None
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        value = json.loads(base64.urlsafe_b64decode(padded.encode()))
    except (ValueError, TypeError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
    if not isinstance(value, dict):
        raise ValidationFailed("Invalid cursor")
    return value


def clamp_limit(limit: int | None, *, default: int = DEFAULT_LIMIT, maximum: int = MAX_LIMIT) -> int:
    if limit is None:
        return default
    return max(1, min(int(limit), maximum))


def trim_overfetch(rows: Sequence[T], limit: int,
                   cursor_of: Callable[[T], dict[str, Any]]) -> tuple[list[T], str | None]:
    """Turn rows fetched with ``limit + 1`` into one page and the next page's cursor.

    The extra row only signals that more exist; the cursor is built from the
    page's last row with ``cursor_of`` (``None`` on the last page).
    """
    items = list(rows[:limit])
    return items, (encode_cursor(cursor_of(items[-1])) if len(rows) > limit and items else None)
