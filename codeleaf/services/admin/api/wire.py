"""Turning collaborator data into safe JSON, and time-cursor parameters."""

from __future__ import annotations

import dataclasses
import re
from datetime import datetime
from enum import Enum
from typing import Any

from fastapi import Request
from pydantic.alias_generators import to_camel

from codeleaf.common.clock import iso
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.pagination import decode_cursor, encode_cursor
from codeleaf.services.admin.domain.timeline import parse_moment

#: Keys never sent to the browser, whatever a collaborator returns.
SECRET_KEYS = frozenset({
    "password", "passwordHash", "password_hash", "token", "tokenHash", "token_hash", "hostToken", "host_token",
    "csrfHash", "accessToken", "refreshToken", "secret", "apiKey",
})
_MAX_DEPTH = 12


def to_wire(value: Any, depth: int = 0) -> Any:
    """JSON-safe data: ISO-8601 Z timestamps, camelCase dataclass fields, secrets removed."""
    if depth > _MAX_DEPTH:
        return None
    if value is None or isinstance(value, bool | int | float | str):
        return value
    if isinstance(value, datetime):
        return iso(value)
    if isinstance(value, Enum):
        return value.value
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return {to_camel(f.name): to_wire(getattr(value, f.name), depth + 1)
                for f in dataclasses.fields(value) if f.name not in SECRET_KEYS}
    if isinstance(value, dict):
        return {str(k): to_wire(v, depth + 1) for k, v in value.items() if str(k) not in SECRET_KEYS}
    if isinstance(value, list | tuple | set | frozenset):
        return [to_wire(v, depth + 1) for v in value]
    if isinstance(value, bytes | bytearray):
        return f"<{len(value)} bytes>"
    return str(value)


def parse_before(before: str | None, cursor: str | None) -> datetime | None:
    """``cursor`` (opaque, from ``nextCursor``) or ``before`` (ISO-8601) as a datetime."""
    if cursor:
        raw = (decode_cursor(cursor) or {}).get("before")
        moment = parse_moment(raw)
        if moment is None:
            raise ValidationFailed("Invalid cursor")
        return moment
    if before:
        moment = parse_moment(before)
        if moment is None:
            raise ValidationFailed("before must be an ISO-8601 timestamp")
        return moment
    return None


def parse_optional_moment(name: str, raw: str) -> datetime | None:
    """A time filter: "" means none, anything unreadable is refused."""
    if not raw.strip():
        return None
    moment = parse_moment(raw)
    if moment is None:
        raise ValidationFailed(f"{name} must be an ISO-8601 timestamp", details={"field": name})
    return moment


def parse_keyset(before: str | None, cursor: str | None) -> tuple[datetime | None, str | None]:
    """Like :func:`parse_before`, plus the row id a ``(time, id)`` cursor carries."""
    moment = parse_before(before, cursor)
    row_id = (decode_cursor(cursor) or {}).get("id") if cursor else None
    if row_id is not None and (not isinstance(row_id, str) or not _CURSOR_ID.match(row_id)):
        raise ValidationFailed("Invalid cursor")
    return moment, row_id


_CURSOR_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def next_cursor(moment: datetime | None, row_id: str | None = None) -> str | None:
    if moment is None:
        return None
    return encode_cursor({"before": iso(moment), "id": row_id} if row_id else {"before": iso(moment)})


def enabled_services(request: Request) -> list[str]:
    """Names of the services running in this app (read from the platform)."""
    platform = getattr(request.app.state, "platform", None)
    return [module.name for module in getattr(platform, "modules", ())]


def correlation_id(request: Request) -> str:
    return str(getattr(request.state, "correlation_id", "") or "")
