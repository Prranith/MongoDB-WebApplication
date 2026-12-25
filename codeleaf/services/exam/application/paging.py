"""Keyset-cursor decoding shared by the exam's paged lists (catalog, roster)."""

from __future__ import annotations

from datetime import datetime

from codeleaf.common.errors import ValidationFailed
from codeleaf.common.pagination import decode_cursor


def decode_position(cursor: str | None, time_key: str, id_key: str) -> tuple[datetime, str] | None:
    """The ``(time, id)`` keyset position a cursor holds; None without a cursor.

    A well-formed cursor that lacks a key or holds a non-ISO time is a client
    error (``ValidationFailed('Invalid cursor')``, a 400), never a 500.
    """
    position = decode_cursor(cursor)
    if not position:
        return None
    try:
        return datetime.fromisoformat(str(position[time_key])), str(position[id_key])
    except (KeyError, TypeError, ValueError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
