"""The error bodies every endpoint and middleware uses, in one place.

Versioned API (``/api/v1/...``)::

    {"error": {"code": "NOT_FOUND", "message": "...", "details": {...}}}

Classic API (every other ``/api/...`` path, spoken by the classic web app)::

    {"error": "...", "code": "NOT_FOUND", ...details}

Exception handlers, the NDJSON stream and the raw-ASGI middlewares all build
their error bodies through :func:`error_body` (or :func:`error_body_for` when
they know the request path) and write raw responses through :func:`send_json`,
so neither wire shape can drift (a Strategy per API version, plus a shared
raw-ASGI JSON writer).
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from starlette.types import Send

INTERNAL_CODE = "INTERNAL"
INTERNAL_MESSAGE = "Something went wrong on our side."


def error_body(code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    """The envelope; ``details`` is included only when given."""
    error: dict[str, Any] = {"code": code, "message": message}
    if details is not None:
        error["details"] = details
    return {"error": error}


def classic_error_body(code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    """The classic flat shape; ``details`` keys sit beside ``error`` and ``code``."""
    return {**(details or {}), "error": message, "code": code}


VERSIONED_PREFIX = "/api/v1"


def is_classic_api(path: str) -> bool:
    """True for ``/api/...`` paths outside the versioned API."""
    return (path == "/api" or path.startswith("/api/")) and not (
        path == VERSIONED_PREFIX or path.startswith(VERSIONED_PREFIX + "/"))


def error_body_for(path: str, code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    """The error body in the shape the API at ``path`` speaks."""
    build = classic_error_body if is_classic_api(path) else error_body
    return build(code, message, details)


def internal_error_body(path: str = "") -> dict[str, Any]:
    """A fresh body for an unexpected server error (never a shared, mutable constant)."""
    return error_body_for(path, INTERNAL_CODE, INTERNAL_MESSAGE)


async def send_json(send: Send, status: int, body: dict[str, Any],
                    extra_headers: Sequence[tuple[bytes, bytes]] = ()) -> None:
    """Write a complete JSON response straight to an ASGI ``send``."""
    payload = json.dumps(body).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(payload)).encode()),
               *extra_headers]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": payload})
