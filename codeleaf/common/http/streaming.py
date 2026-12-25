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

import contextvars
import json
import queue
import threading
from collections.abc import Callable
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


def wants_stream(request: Request) -> bool:
    return NDJSON in request.headers.get("accept", "")


def _encode(value: Any) -> Any:
    if isinstance(value, BaseModel):
        return value.model_dump(by_alias=True, mode="json")
    return jsonable_encoder(value)


async def respond(request: Request, work: Callable[[], Any], *, status_code: int = 200):
    """Run blocking ``work`` off the event loop and deliver its result."""
    if not wants_stream(request):
        result = await run_in_threadpool(contextvars.copy_context().run, work)
        if isinstance(result, JSONResponse):
            return result
        return JSONResponse(_encode(result), status_code=status_code)
    return StreamingResponse(_stream(work, status_code), media_type=NDJSON,
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


def _stream(work: Callable[[], Any], status_code: int):
    events: queue.Queue = queue.Queue()
    done = object()
    context = contextvars.copy_context()

    def run() -> None:
        reporter = progress.ProgressReporter(sink=lambda event: events.put(event.to_dict()))
        token = progress.activate(reporter)
        try:
            result = work()
            if isinstance(result, JSONResponse):
                # Honour the status a handler chose itself (e.g. 202 for a queued job).
                body = json.loads(bytes(result.body)) if result.body else None
                events.put({"type": "result", "status": result.status_code, "body": body})
            else:
                events.put({"type": "result", "status": status_code, "body": _encode(result)})
        except AppError as exc:
            events.put({"type": "result", "status": exc.status, "body": {"error": exc.to_dict()}})
        except Exception:  # noqa: BLE001 - reported to the client as a 500
            log.exception("stream_work_failed")
            events.put({"type": "result", "status": 500, "body": internal_error_body()})
        finally:
            progress.deactivate(token)
            events.put(done)

    threading.Thread(target=context.run, args=(run,), daemon=True, name="progress-stream").start()

    def generate():
        while True:
            try:
                item = events.get(timeout=HEARTBEAT_SECONDS)
            except queue.Empty:
                yield b'{"type":"heartbeat"}\n'
                continue
            if item is done:
                return
            yield (json.dumps(item, separators=(",", ":")) + "\n").encode()

    return generate()
