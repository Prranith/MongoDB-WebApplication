"""One place that may refuse an API request before any route sees it.

A service can provide a :class:`RequestGate` (platform controls do); the
middleware asks it about every request and answers its refusal in the error
shape of the API the request went to. Without a provider the middleware is
not installed at all.
"""

from __future__ import annotations

from typing import Protocol, runtime_checkable

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from codeleaf.common.errors import AppError
from codeleaf.common.http.envelope import error_body_for, send_json


@runtime_checkable
class RequestGate(Protocol):
    async def refusal(self, scope: Scope, receive: Receive) -> tuple[AppError | None, Receive]:
        """Why this request may not proceed (or None), and the ``receive`` to continue with.

        A gate that reads the request body returns a ``receive`` that delivers it again.
        """


class RequestGateMiddleware:
    def __init__(self, app: ASGIApp, *, gate: RequestGate) -> None:
        self.app = app
        self._gate = gate

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        refusal, receive = await self._gate.refusal(scope, receive)
        if refusal is None:
            await self.app(scope, receive, send)
            return
        wire = refusal.to_dict()
        await send_json(send, refusal.status,
                        error_body_for(scope["path"], wire["code"], wire["message"], wire.get("details")),
                        extra_headers=[(b"cache-control", b"no-store")])


async def buffered_body(receive: Receive) -> tuple[bytes, Receive]:
    """The whole request body, and a ``receive`` that delivers it again to the route."""
    chunks: list[bytes] = []
    more = True
    while more:
        message = await receive()
        if message["type"] != "http.request":   # the client went away
            break
        chunks.append(message.get("body", b""))
        more = message.get("more_body", False)
    body = b"".join(chunks)
    delivered = False

    async def replay() -> Message:
        nonlocal delivered
        if delivered:
            return await receive()
        delivered = True
        return {"type": "http.request", "body": body, "more_body": False}

    return body, replay
