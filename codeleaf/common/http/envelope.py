"""The one error envelope every endpoint and middleware uses, in one place.

``{"error": {"code": "NOT_FOUND", "message": "...", "details": {...}}}``

Exception handlers, the NDJSON stream and the raw-ASGI middlewares all build
their error bodies through :func:`error_body` and write raw responses through
:func:`send_json`, so the wire shape cannot drift between them (a small
Builder plus a shared raw-ASGI JSON writer).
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


def internal_error_body() -> dict[str, Any]:
    """A fresh envelope for an unexpected server error (never a shared, mutable constant)."""
    return error_body(INTERNAL_CODE, INTERNAL_MESSAGE)


async def send_json(send: Send, status: int, body: dict[str, Any],
                    extra_headers: Sequence[tuple[bytes, bytes]] = ()) -> None:
    """Write a complete JSON response straight to an ASGI ``send``."""
    payload = json.dumps(body).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(payload)).encode()),
               *extra_headers]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": payload})
