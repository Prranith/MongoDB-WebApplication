"""Respond with JSON, or with an NDJSON progress stream when the client asks.

Endpoints that may take seconds (code runs, grading) call :func:`respond`.
With ``Accept: application/x-ndjson`` the client receives::

    {"type": "progress", "percent": 40, "label": "Compiling", ...}
    {"type": "heartbeat"}
    {"type": "result", "status": 200, "body": {...}}

Otherwise it receives the plain JSON body. Both paths run the same work
function, so behaviour is identical apart from transport.
"""

from __future__ import annotations

import asyncio
import contextvars
import json
import threading
from collections.abc import AsyncIterator, Callable
from typing import Any

from fastapi import Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from codeleaf.common import progress
from codeleaf.common.errors import AppError
from codeleaf.common.http.envelope import internal_error_body
from codeleaf.common.logging import get_logger

log = get_logger(__name__)

NDJSON = "application/x-ndjson"
HEARTBEAT_SECONDS = 5.0
#: Every hop must pass each line on at once: no caching, no compression, no proxy buffering.
STREAM_HEADERS = {"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"}
_HEARTBEAT = b'{"type":"heartbeat"}\n'


def wants_stream(request: Request) -> bool:
    return NDJSON in request.headers.get("accept", "")


def ndjson_line(item: Any) -> bytes:
    """One event of an NDJSON stream. NaN and infinities are refused, as in a JSON response."""
    return (json.dumps(item, separators=(",", ":"), allow_nan=False) + "\n").encode()


def _encode(value: Any) -> Any:
    if isinstance(value, BaseModel):
        return value.model_dump(by_alias=True, mode="json")
    return jsonable_encoder(value)


async def respond(request: Request, work: Callable[[], Any], *, status_code: int = 200):
    """Run blocking ``work`` off the event loop and deliver its result."""
    if wants_stream(request):
        return stream_response(work, status_code=status_code)
    result = await run_in_threadpool(contextvars.copy_context().run, work)
    if isinstance(result, JSONResponse):
        return result
    return JSONResponse(_encode(result), status_code=status_code)


def stream_response(work: Callable[[], Any], *, status_code: int = 200) -> StreamingResponse:
    """The NDJSON half of :func:`respond`, for routes whose plain JSON answer FastAPI builds itself."""
    return StreamingResponse(_stream(work, status_code, contextvars.copy_context()), media_type=NDJSON,
                             headers=STREAM_HEADERS)


async def _stream(work: Callable[[], Any], status_code: int, context: contextvars.Context) -> AsyncIterator[bytes]:
    """Events of ``work``, which runs on its own thread, as they are reported.

    The generator waits on the event loop, not on a pool thread, so an open
    stream costs no worker and stops at once when the client goes away. The
    work itself is not interrupted: it finishes and its events are dropped.
    """
    loop = asyncio.get_running_loop()
    lines: asyncio.Queue[bytes | None] = asyncio.Queue()

    def emit(line: bytes | None) -> None:
        try:
            loop.call_soon_threadsafe(lines.put_nowait, line)
        except RuntimeError:
            pass  # the loop has closed: nobody is reading any more

    def run() -> None:
        token = progress.activate(progress.ProgressReporter(sink=lambda event: emit(ndjson_line(event.to_dict()))))
        try:
            emit(_result_line(work, status_code))
        finally:
            progress.deactivate(token)
            emit(None)

    threading.Thread(target=context.run, args=(run,), daemon=True, name="progress-stream").start()
    while True:
        try:
            line = await asyncio.wait_for(lines.get(), timeout=HEARTBEAT_SECONDS)
        except TimeoutError:
            yield _HEARTBEAT
            continue
        if line is None:
            return
        yield line


def _result_line(work: Callable[[], Any], status_code: int) -> bytes:
    """Run ``work`` and encode what it returned or raised as the final ``result`` event."""
    try:
        result = work()
        if isinstance(result, JSONResponse):
            # Honour the status a handler chose itself (e.g. 202 for a queued job).
            body = json.loads(bytes(result.body)) if result.body else None
            return ndjson_line({"type": "result", "status": result.status_code, "body": body})
        return ndjson_line({"type": "result", "status": status_code, "body": _encode(result)})
    except AppError as exc:
        return ndjson_line({"type": "result", "status": exc.status, "body": {"error": exc.to_dict()}})
    except Exception:  # noqa: BLE001 - reported to the client as a 500
        log.exception("stream_work_failed")
        return ndjson_line({"type": "result", "status": 500, "body": internal_error_body()})
