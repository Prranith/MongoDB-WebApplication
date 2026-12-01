"""Opt-in NDJSON progress streaming for execution routes.

A client that sends ``Accept: application/x-ndjson`` receives one JSON object
per line while the route works::

    {"type": "progress", "percent": 42.0, "label": "Compiling main.cpp", ...}
    {"type": "heartbeat"}
    {"type": "result", "httpStatus": 200, "data": { ...the normal JSON... }}

The wrapped view runs unchanged in a worker thread with a copy of the
request context, so its validation, idempotency and error handling are
exactly what non-streaming clients get. Without the header the view is
called directly and nothing changes.
"""

from __future__ import annotations

import functools
import json
import queue
import threading

from flask import Response, copy_current_request_context, current_app, request, stream_with_context

from services.compiler import progress
from utils.logger import get_logger

log = get_logger(__name__)
STREAM_TYPE = "application/x-ndjson"
HEARTBEAT_SECONDS = 5.0


def wants_stream() -> bool:
    return STREAM_TYPE in (request.headers.get("Accept") or "")


def progress_stream(view):
    @functools.wraps(view)
    def wrapper(*args, **kwargs):
        if not wants_stream():
            return view(*args, **kwargs)

        events: "queue.Queue[dict | None]" = queue.Queue()
        reporter = progress.Progress(events.put)

        @copy_current_request_context
        def work():
            token = progress.activate(reporter)
            try:
                response = current_app.make_response(view(*args, **kwargs))
                body = response.get_data(as_text=True)
                try:
                    data = json.loads(body) if body else {}
                except ValueError:
                    data = {"status": "error", "error": body[:500]}
                events.put({"type": "result", "httpStatus": response.status_code, "data": data})
            except Exception as exc:  # the stream must always end with a result
                log.error("progress_stream_failed", path=request.path, error=str(exc)[:500])
                events.put({
                    "type": "result",
                    "httpStatus": 500,
                    "data": {"status": "error", "error": "Server error during execution", "stderr": "Server error during execution", "code": 1},
                })
            finally:
                progress.deactivate(token)
                events.put(None)

        reporter.update(2, "Request received by the CodeLeaf server", stage="queued")
        threading.Thread(target=work, name="codeleaf-progress-request", daemon=True).start()

        def generate():
            while True:
                try:
                    item = events.get(timeout=HEARTBEAT_SECONDS)
                except queue.Empty:
                    # Keeps proxies from closing an idle stream during a long compile.
                    yield '{"type":"heartbeat"}\n'
                    continue
                if item is None:
                    return
                yield json.dumps(item, separators=(",", ":")) + "\n"

        return Response(
            stream_with_context(generate()),
            mimetype=STREAM_TYPE,
            headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
        )

    return wrapper


def reserve_room_id_streamed(reserve) -> dict:
    """Run ``reserve(on_attempt)`` and stream every attempt as progress.

    The create form shows "Creating room…" with these steps until a free ID
    is locked in for it; the response carries the ID and its token.
    """
    from services.shared import room_ids

    progress.report(5, "Creating room…", "Looking for a free room ID", stage="reserve")

    def on_attempt(attempt, candidate, accepted):
        shown = room_ids.display(candidate)
        if accepted:
            progress.report(95, "Room ID reserved", shown, stage="reserve")
        else:
            progress.report(min(90, 5 + attempt * 10), "Creating room…", f"{shown} is taken, trying another", stage="reserve")

    room_id, token = reserve(on_attempt)
    return {"status": "ok", "roomId": room_id, "display": room_ids.display(room_id), "token": token}
