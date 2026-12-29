"""Cross-cutting ASGI middleware, one concern each (Single Responsibility).

* :class:`CorrelationMiddleware`: correlation id, trusted client IP, log context.
* :class:`OriginGuardMiddleware`: CSRF origin check, delegating the decision to
  an :class:`OriginPolicy` (Strategy; :class:`SameOriginOrAllowList` by default).
* :class:`RequestTelemetryMiddleware`: request telemetry and the access log.

They compose as a Chain of Responsibility; ``create_app`` adds them so the
correlation middleware is outermost, the origin guard rejects before any
telemetry or idempotency work, and telemetry wraps everything that runs.

Implemented as plain ASGI (not BaseHTTPMiddleware) so streamed responses pass
through untouched.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from collections.abc import Iterable
from typing import Protocol

import anyio
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from codeleaf.common.http.envelope import INTERNAL_CODE, error_body_for, send_json
from codeleaf.common.ids import new_id
from codeleaf.common.logging import bind_request_context, clear_request_context, get_logger
from codeleaf.common.security import known_subject_of
from codeleaf.common.telemetry import RequestRecorder

log = get_logger(__name__)

_UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}
_SAFE_ID = re.compile(r"^[A-Za-z0-9._:-]{1,100}$")
CORRELATION_HEADER = "X-Correlation-ID"


# Correlation ------------------------------------------------------------------
class CorrelationMiddleware:
    """Gives every request a correlation id (echoing a safe incoming one) and binds the log context.

    Forwarded client addresses are trusted only when ``trust_forwarded`` (the
    platform runs behind a known proxy); the address lands in
    ``scope["state"]["client_ip"]`` for :func:`codeleaf.common.security.client_ip_of`.
    """

    def __init__(self, app: ASGIApp, *, trust_forwarded: bool = False) -> None:
        self.app = app
        self.trust_forwarded = trust_forwarded

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        incoming = headers.get("x-correlation-id", "")
        correlation_id = incoming if _SAFE_ID.match(incoming) else new_id()
        state = scope.setdefault("state", {})
        state["correlation_id"] = correlation_id
        if self.trust_forwarded and headers.get("x-forwarded-for"):
            state["client_ip"] = headers["x-forwarded-for"].split(",")[0].strip()
        clear_request_context()
        bind_request_context(correlation_id=correlation_id, method=scope["method"], path=scope["path"])

        async def stamped(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)[CORRELATION_HEADER] = correlation_id
            await send(message)

        await self.app(scope, receive, stamped)


# Origin guard -------------------------------------------------------------------
class OriginPolicy(Protocol):
    def allows(self, headers: Headers) -> bool:
        """Whether a state-changing request carrying these headers may proceed."""


class SameOriginOrAllowList:
    """Same-origin requests and the configured CORS origins pass.

    Requests without an ``Origin`` header (server-to-server webhooks) pass and
    must authenticate some other way. ``X-Forwarded-Host`` counts only when
    forwarded headers are trusted.
    """

    def __init__(self, allowed_origins: Iterable[str] = (), *, trust_forwarded: bool = False) -> None:
        self.allowed_origins = {o.rstrip("/") for o in allowed_origins}
        self.trust_forwarded = trust_forwarded

    def allows(self, headers: Headers) -> bool:
        origin = headers.get("origin")
        if not origin:
            return True
        origin = origin.rstrip("/")
        if origin in self.allowed_origins:
            return True
        host = headers.get("x-forwarded-host") if self.trust_forwarded else None
        host = host or headers.get("host", "")
        return origin.split("://", 1)[-1] == host


class OriginGuardMiddleware:
    """CSRF: cookie-authenticated API writes are refused when the browser reports a foreign ``Origin``."""

    def __init__(self, app: ASGIApp, *, policy: OriginPolicy) -> None:
        self.app = app
        self.policy = policy

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (scope["type"] == "http" and scope["method"] in _UNSAFE and scope["path"].startswith("/api/")
                and not self.policy.allows(Headers(scope=scope))):
            await send_json(send, 403, error_body_for(scope["path"], "ORIGIN_REJECTED", "Cross-site request refused"))
            return
        await self.app(scope, receive, send)


# Telemetry ------------------------------------------------------------------------
#: Recorded (never sent) for a request whose caller left before it was answered.
CLIENT_CLOSED_REQUEST = 499


#: How the final line of a v1 progress stream begins (common/http/streaming.py).
_STREAM_RESULT = b'{"type":"result","status":'


class _ResponseObserver:
    """Wraps ``send``: remembers the status and the first error body."""

    def __init__(self, send: Send) -> None:
        self._send = send
        self.status = 500
        self.answered = False
        self._error = ""
        self._error_seen = False

    async def __call__(self, message: Message) -> None:
        if message["type"] == "http.response.start":
            self.status = message["status"]
            self.answered = True
        elif message.get("body", b"").startswith(_STREAM_RESULT):
            self._read_stream_result(message["body"])
        elif message["type"] == "http.response.body" and self.status >= 400 and not self._error_seen:
            self._error_seen = True
            self._error = error_summary(message.get("body", b""))
        await self._send(message)

    def _read_stream_result(self, line: bytes) -> None:
        """A progress stream starts with 200; how the work ended is in its last line."""
        status = line[len(_STREAM_RESULT):len(_STREAM_RESULT) + 3]
        if status.isdigit() and int(status) >= 400:
            self.status = int(status)
            self._error_seen = True
            self._error = error_summary(line)

    def abandoned(self) -> None:
        """The caller left (pressed Stop, closed the page). Before an answer that is a 499, not a server error."""
        if not self.answered:
            self.status = CLIENT_CLOSED_REQUEST
            self._error = "CLIENT_CLOSED: The caller left before the answer"

    def error_code(self) -> str:
        """The error envelope's code; ``INTERNAL`` for a server error that sent no body."""
        if self._error:
            return self._error
        return INTERNAL_CODE if self.status >= 500 and not self._error_seen else ""


class RequestTelemetryMiddleware:
    """Records one telemetry row and one access-log line per tracked API request.

    Only paths under ``tracked_prefix`` are recorded; ``untracked_prefixes``
    are paths under it whose traffic is not user load (e.g. the admin
    console's own polling). Recording runs on a few threads of its own: it
    writes to the database, and the event loop serves everybody else.
    """

    RECORDING_THREADS = 4

    def __init__(self, app: ASGIApp, *, recorder: RequestRecorder, untracked_prefixes: Iterable[str] = (),
                 tracked_prefix: str = "/api/") -> None:
        self.app = app
        self.recorder = recorder
        self.untracked_prefixes = tuple(untracked_prefixes)
        self.tracked_prefix = tracked_prefix
        self._threads = anyio.CapacityLimiter(self.RECORDING_THREADS)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"]
        started = time.perf_counter()
        observer = _ResponseObserver(send)
        try:
            await self.app(scope, receive, observer)
        except asyncio.CancelledError:
            observer.abandoned()
            raise
        finally:
            if path.startswith(self.tracked_prefix) and not path.startswith(self.untracked_prefixes):
                elapsed_ms = (time.perf_counter() - started) * 1000
                with anyio.CancelScope(shield=True):   # an abandoned request is recorded too
                    await anyio.to_thread.run_sync(self._record, scope, observer, elapsed_ms, limiter=self._threads)

    def _record(self, scope: Scope, observer: _ResponseObserver, elapsed_ms: float) -> None:
        path = scope["path"]
        route_path = getattr(scope.get("route"), "path", path)
        state = scope.get("state") or {}
        self.recorder.record(method=scope["method"], path=path, route=route_path, status=observer.status,
                             duration_ms=elapsed_ms, subject=known_subject_of(scope),
                             correlation_id=state.get("correlation_id", ""), error=observer.error_code())
        log.info("request_completed", status=observer.status, ms=round(elapsed_ms, 1))


def error_summary(body: bytes, limit: int = 300) -> str:
    """``"CODE: message"`` from an error envelope in the first body chunk, else ''."""
    if not body or len(body) > 8192:
        return ""
    try:
        parsed = json.loads(body)
        if parsed.get("type") == "result":
            parsed = parsed.get("body") or {}
        error = parsed.get("error")
    except (ValueError, AttributeError, UnicodeDecodeError):
        return ""
    if isinstance(error, dict):
        code, message = str(error.get("code") or ""), str(error.get("message") or "")
    else:   # the classic envelope: the message under "error", the code beside it
        code, message = str(parsed.get("code") or "") if error else "", str(error or "")
    return (f"{code}: {message}" if code and message else code or message)[:limit]
