"""The gateway the classic routes use to reach the versioned API (Anti-Corruption Layer).

The classic browser app (``web/``) speaks the original ``/api/...`` routes and
response shapes. Each classic route is a thin translation: it calls one or more
``/api/v1`` routes in-process through this gateway and reshapes the answer.

Going through HTTP (in-process, over ASGI) rather than calling service objects
keeps this adapter coupled only to the public v1 contract: services can change
their internals freely, and removing this package removes the classic API.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from contextlib import aclosing
from dataclasses import dataclass, field
from typing import Any

import anyio
import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from codeleaf.common.errors import AppError, ServiceUnavailable
from codeleaf.common.http.envelope import INTERNAL_CODE, INTERNAL_MESSAGE, classic_error_body
from codeleaf.common.http.streaming import NDJSON
from codeleaf.common.logging import get_logger
from codeleaf.contracts.platform import FEATURE_DISABLED

log = get_logger(__name__)

#: Request headers carried to the v1 call (identity, client and CSRF context).
FORWARDED_HEADERS = ("cookie", "origin", "referer", "user-agent", "accept-language", "x-forwarded-for",
                     "x-real-ip", "x-forwarded-proto", "x-forwarded-host", "x-correlation-id", "x-admin-csrf")

#: Marks a gateway call, so telemetry and rate limits can tell it from browser traffic.
GATEWAY_HEADER = "x-codeleaf-gateway"


@dataclass
class V1Reply:
    """One answer from the v1 API."""

    status: int
    body: Any
    headers: httpx.Headers
    set_cookies: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return 200 <= self.status < 300

    @property
    def error(self) -> dict[str, Any]:
        """The v1 error envelope's inner object (empty when there is none)."""
        if isinstance(self.body, dict) and isinstance(self.body.get("error"), dict):
            return self.body["error"]
        return {}


class V1Gateway:
    """Calls ``/api/v1`` routes of the running app on behalf of a classic request."""

    def __init__(self, request: Request) -> None:
        self._request = request

    def _headers(self, extra: Mapping[str, str] | None) -> dict[str, str]:
        incoming = self._request.headers
        headers = {name: incoming[name] for name in FORWARDED_HEADERS if name in incoming}
        headers[GATEWAY_HEADER] = "1"
        headers.update(extra or {})
        return headers

    def _client(self, transport_type: type[httpx.AsyncBaseTransport] = httpx.ASGITransport) -> httpx.AsyncClient:
        client = self._request.client
        transport = transport_type(app=self._request.app, client=(client.host, client.port) if client else
                                   ("127.0.0.1", 0))
        return httpx.AsyncClient(transport=transport, base_url=str(self._request.base_url).rstrip("/"),
                                 timeout=None)

    async def call(self, method: str, path: str, *, json_body: Any = None, params: Mapping[str, Any] | None = None,
                   content: bytes | None = None, files: Any = None, data: Any = None,
                   headers: Mapping[str, str] | None = None) -> V1Reply:
        """One v1 call. ``path`` is relative to ``/api/v1`` (e.g. ``/exams/123``)."""
        kwargs: dict[str, Any] = {"params": _clean(params), "headers": self._headers(headers)}
        if json_body is not None:
            kwargs["json"] = json_body
        if content is not None:
            kwargs["content"] = content
        if files is not None:
            kwargs["files"] = files
        if data is not None:
            kwargs["data"] = data
        async with self._client() as client:
            response = await client.request(method, f"/api/v1{path}", **kwargs)
            reply = _reply(response)
        refusal = switched_off(reply.status, reply.body)
        if refusal is not None:
            raise refusal   # answered as {"status": "error", "error", "code", "feature"} whichever route asked
        return reply

    async def stream(self, method: str, path: str, *, json_body: Any = None,
                     params: Mapping[str, Any] | None = None,
                     headers: Mapping[str, str] | None = None) -> tuple[int, httpx.Headers, AsyncIterator[bytes]]:
        """A streamed v1 call: (status, headers, body chunks), returned as soon as v1 starts answering.

        Each chunk arrives when v1 sends it. The caller must consume the chunks or close the iterator;
        closing it stops the v1 call.
        """
        client = self._client(StreamingASGITransport)
        request = client.build_request(method, f"/api/v1{path}", json=json_body, params=_clean(params),
                                       headers=self._headers(headers))
        try:
            response = await client.send(request, stream=True)
        except BaseException:
            await client.aclose()
            raise
        return response.status_code, response.headers, _StreamedBody(response, client)


class _StreamedBody(AsyncIterator[bytes]):
    """The body chunks of a streamed v1 answer; closing it (or reading it to the end) ends the v1 call.

    A class, not a generator: closing a generator nobody has started yet would skip its clean-up.
    """

    def __init__(self, response: httpx.Response, client: httpx.AsyncClient) -> None:
        self._response = response
        self._client = client
        self._chunks = response.aiter_raw()

    async def __anext__(self) -> bytes:
        try:
            return await anext(self._chunks)
        except BaseException:   # the end of the body, an error, or the reader being cancelled
            await self.aclose()
            raise

    async def aclose(self) -> None:
        await self._chunks.aclose()
        await self._response.aclose()
        await self._client.aclose()


# Streaming transport ----------------------------------------------------------------------
class StreamingASGITransport(httpx.AsyncBaseTransport):
    """An in-process ASGI transport that streams.

    ``httpx.ASGITransport`` runs the app to its end and only then returns the
    response, so progress lines all arrive together when the work is over.
    This one returns at ``http.response.start`` and hands over each body chunk
    as the app sends it.
    """

    def __init__(self, app: ASGIApp, client: tuple[str, int] = ("127.0.0.1", 0)) -> None:
        self._app = app
        self._client = client

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        scope: Scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": request.method,
            "headers": [(name.lower(), value) for name, value in request.headers.raw],
            "scheme": request.url.scheme, "path": request.url.path,
            "raw_path": request.url.raw_path.split(b"?")[0], "query_string": request.url.query,
            "server": (request.url.host, request.url.port), "client": self._client, "root_path": "",
        }
        exchange = _AppExchange(self._app, scope, request.stream)
        status, headers = await exchange.start()
        return httpx.Response(status, headers=headers, stream=exchange)


class _AppExchange(httpx.AsyncByteStream):
    """One request to the app: it runs in its own task and this side reads what it sends.

    The task gets a copy of the caller's context, so context variables (log
    context, request scope) are visible to the app and its changes stay there.
    At most :data:`BUFFERED_MESSAGES` messages wait here: a slow reader slows
    the app down instead of filling memory (media downloads).
    """

    BUFFERED_MESSAGES = 16
    #: How long closing waits for an app that is busy in a thread and cannot stop at once.
    CLOSE_SECONDS = 5.0
    #: The event loop keeps only weak references to tasks; a task still stopping after a close stays here.
    _stopping: set[asyncio.Task[None]] = set()

    def __init__(self, app: ASGIApp, scope: Scope, body: Any) -> None:
        self._app = app
        self._scope = scope
        self._request_body = body.__aiter__()
        self._request_read = False
        self._messages: asyncio.Queue[Message | None] = asyncio.Queue(self.BUFFERED_MESSAGES)
        self._answered = asyncio.Event()
        self._started = False
        self._error: Exception | None = None
        self._closed = False
        self._task: asyncio.Task[None] | None = None

    async def start(self) -> tuple[int, list[tuple[bytes, bytes]]]:
        """Run the app until it starts answering. An exception before that is raised here."""
        self._task = asyncio.create_task(self._run(), name="v1-stream")
        try:
            message = await self._messages.get()
        except BaseException:
            await self.aclose()
            raise
        if message is None:
            raise self._error or RuntimeError("The app ended without answering")
        return message["status"], list(message.get("headers", []))

    async def __aiter__(self) -> AsyncIterator[bytes]:
        while (message := await self._messages.get()) is not None:
            if message.get("body"):
                yield message["body"]

    async def aclose(self) -> None:
        """Stop the app if it is still running, and wait for it: no task outlives its reader."""
        self._closed = True
        task = self._task
        if task is None or task.done():
            return
        task.cancel()
        self._stopping.add(task)
        task.add_done_callback(self._stopping.discard)
        with anyio.CancelScope(shield=True):   # the reader itself is often being cancelled here
            await asyncio.wait({task}, timeout=self.CLOSE_SECONDS)

    async def _run(self) -> None:
        try:
            await self._app(self._scope, self._receive, self._send)
        except Exception as exc:  # noqa: BLE001 - raised by start(), or logged once the answer has begun
            self._error = exc
            if self._started:
                log.warning("v1_stream_ended_by_error", path=self._scope["path"], error=type(exc).__name__)
        except asyncio.CancelledError:
            if self._closed:
                raise
            self._error = RuntimeError("The app was cancelled")   # not by the reader, so tell it the end came
        finally:
            self._answered.set()
        await self._messages.put(None)

    async def _receive(self) -> Message:
        if self._request_read:
            await self._answered.wait()
            return {"type": "http.disconnect"}
        try:
            return {"type": "http.request", "body": await anext(self._request_body), "more_body": True}
        except StopAsyncIteration:
            self._request_read = True
            return {"type": "http.request", "body": b"", "more_body": False}

    async def _send(self, message: Message) -> None:
        if message["type"] == "http.response.start":
            self._started = True
        elif message["type"] != "http.response.body":
            return
        await self._messages.put(message)
        if message["type"] == "http.response.body" and not message.get("more_body", False):
            self._answered.set()


def switched_off(status: int, body: Any) -> ServiceUnavailable | None:
    """The platform-controls refusal in a v1 answer (a paused feature, maintenance), or None.

    Kept whole for the browser: routes reword v1 errors in their own ways, this one must always
    carry its code and the administrator's message.
    """
    error = body.get("error") if status == 503 and isinstance(body, dict) else None
    if not isinstance(error, dict) or error.get("code") != FEATURE_DISABLED:
        return None
    details = error.get("details") if isinstance(error.get("details"), dict) else {}
    return ServiceUnavailable(str(error.get("message") or ""), code=FEATURE_DISABLED,
                              details={**details, "status": "error"})


def _clean(params: Mapping[str, Any] | None) -> dict[str, Any] | None:
    if not params:
        return None
    return {key: value for key, value in params.items() if value is not None and value != ""}


def _reply(response: httpx.Response) -> V1Reply:
    body: Any = None
    if response.content:
        try:
            body = response.json()
        except (json.JSONDecodeError, UnicodeDecodeError):
            body = response.content
    return V1Reply(response.status_code, body, response.headers, response.headers.get_list("set-cookie"))


# Responses ------------------------------------------------------------------------------
class ClassicJSONResponse(JSONResponse):
    """JSON as the classic (Flask) API wrote it: keys sorted, so objects the UI iterates keep their order."""

    def render(self, content: Any) -> bytes:
        return json.dumps(content, sort_keys=True, ensure_ascii=False, allow_nan=False,
                          separators=(",", ":")).encode("utf-8")


def classic_json(body: Any, status: int = 200, *, reply: V1Reply | None = None) -> JSONResponse:
    """A classic JSON answer; cookies the v1 call set (sign-in, sign-out) are passed on."""
    response = ClassicJSONResponse(body, status_code=status)
    if reply is not None:
        relay_cookies(reply, response)
    return response


def relay_cookies(reply: V1Reply, response: Response) -> Response:
    for cookie in reply.set_cookies:
        response.headers.append("set-cookie", cookie)
    return response


def classic_error(reply: V1Reply, *, message: str | None = None, **extra: Any) -> JSONResponse:
    """A v1 error in the classic flat shape: ``{"error": message, "code": code, **details}``."""
    error = reply.error
    details = error.get("details") if isinstance(error.get("details"), dict) else {}
    body = {**details, "error": message or error.get("message") or "Request failed",
            "code": error.get("code") or "ERROR", **extra}
    response = ClassicJSONResponse(body, status_code=reply.status)
    retry_after = reply.headers.get("retry-after")
    if retry_after:
        response.headers["Retry-After"] = retry_after
    return relay_cookies(reply, response)


def translate(reply: V1Reply, shape: Callable[[Any], Any], status: int | None = None) -> JSONResponse:
    """The classic answer for a v1 reply: ``shape(body)`` on success, the classic error otherwise."""
    if not reply.ok:
        return classic_error(reply)
    return classic_json(shape(reply.body), status or reply.status, reply=reply)


# Streamed answers -------------------------------------------------------------------------
class ClosingStreamingResponse(StreamingResponse):
    """A streamed answer that closes its source at once when the client leaves (not at the next collection)."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            close = getattr(self.body_iterator, "aclose", None)
            if close is not None:
                with anyio.CancelScope(shield=True):
                    await close()


#: (v1 status, v1 body) -> (classic status, classic body)
Outcome = Callable[[int, Any], tuple[int, Any]]


def wants_ndjson(request: Request) -> bool:
    return NDJSON in (request.headers.get("accept") or "")


def classic_line(item: dict[str, Any]) -> bytes:
    """One line of a classic stream; keys sorted, as in :class:`ClassicJSONResponse`."""
    return (json.dumps(item, separators=(",", ":"), sort_keys=True, allow_nan=False) + "\n").encode()


RECEIVED_LINE = classic_line({"type": "progress", "percent": 2, "label": "Request received by the CodeLeaf server",
                              "detail": "", "stage": "queued", "scope": "", "elapsedMs": 0})


def classic_stream(gateway: V1Gateway, path: str, payload: Any, outcome: Outcome, *,
                   params: Mapping[str, Any] | None = None,
                   prepare: Callable[[], Awaitable[None]] | None = None) -> StreamingResponse:
    """POST a v1 work route and answer with the classic NDJSON stream.

    The first line ("Request received") is sent before v1 is called; v1's
    progress lines follow as they are reported, and its result line
    (``{"status","body"}``) becomes ``{"httpStatus","data"}`` through
    ``outcome``. A v1 answer that is plain JSON (a refusal, an error) becomes
    the result line, so the browser reads one format. ``prepare`` runs after the
    first line, for a lookup ``outcome`` needs.
    """
    return ClosingStreamingResponse(
        _classic_lines(gateway, path, payload, outcome, params, prepare), media_type=NDJSON,
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


async def _classic_lines(gateway: V1Gateway, path: str, payload: Any, outcome: Outcome,
                         params: Mapping[str, Any] | None,
                         prepare: Callable[[], Awaitable[None]] | None) -> AsyncIterator[bytes]:
    yield RECEIVED_LINE
    try:
        if prepare is not None:
            await prepare()
        status, headers, chunks = await gateway.stream("POST", path, json_body=payload, params=params,
                                                       headers={"accept": NDJSON})
        async with aclosing(chunks):
            if NDJSON not in headers.get("content-type", ""):
                yield _classic_result(status, _parsed(b"".join([chunk async for chunk in chunks])), outcome)
                return
            async for line in _lines(chunks):
                event = _parsed(line)
                if not isinstance(event, dict):
                    continue
                if event.get("type") == "result":
                    yield _classic_result(int(event.get("status") or 200), event.get("body"), outcome)
                else:
                    yield line + b"\n"
    except AppError as refusal:   # a lookup in ``prepare`` met a paused feature
        code, data = refused_result(refusal)
        yield classic_line({"type": "result", "httpStatus": code, "data": data})
    except Exception:  # noqa: BLE001 - the answer has begun, so the failure is its last line
        log.exception("classic_stream_failed", path=path)
        yield classic_line({"type": "result", "httpStatus": 500,
                            "data": {"status": "error", "error": INTERNAL_MESSAGE, "code": INTERNAL_CODE}})


async def _lines(chunks: AsyncIterator[bytes]) -> AsyncIterator[bytes]:
    """The non-empty lines of a chunked body."""
    buffer = b""
    async for chunk in chunks:
        *complete, buffer = (buffer + chunk).split(b"\n")
        for line in complete:
            if line.strip():
                yield line
    if buffer.strip():
        yield buffer


def refused_result(refusal: AppError) -> tuple[int, dict[str, Any]]:
    """``(status, classic body)`` of a refusal, for an answer that has already begun."""
    return refusal.status, classic_error_body(refusal.code, refusal.message, refusal.details)


def _parsed(raw: bytes) -> Any:
    try:
        return json.loads(raw) if raw else None
    except ValueError:
        return None


def _classic_result(status: int, body: Any, outcome: Outcome) -> bytes:
    refusal = switched_off(status, body)
    code, data = refused_result(refusal) if refusal is not None else outcome(status, body)
    return classic_line({"type": "result", "httpStatus": code, "data": data})
