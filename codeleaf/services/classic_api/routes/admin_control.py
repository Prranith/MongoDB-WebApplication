"""Control routes of the operations console: thin pass-throughs to the v1 admin API.

Every route below ``/api/admin`` has the path, body and answer of the v1 route of the same name
below ``/api/v1/admin`` (see ``services/admin/api``); only the error shape is the classic flat one:
``{"error": message, "code": CODE, "details": {...}}`` with the v1 status. A v1 ``204`` answers
``{"ok": true}``. The administrator's cookie and ``X-CSRF-Token`` are forwarded, and v1 checks them.

The older console routes (lists, details, sign-out, status, delete, end) stay in ``admin.py``.
"""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import Response, StreamingResponse

from codeleaf.services.classic_api.gateway import ClassicJSONResponse, V1Gateway, V1Reply, classic_json
from codeleaf.services.classic_api.routes.admin import ADMIN_MESSAGES, Console

#: (method, path below /api/admin), the same below /api/v1/admin.
ROUTES: tuple[tuple[str, str], ...] = (
    ("GET", "/pulse"),
    ("GET", "/events"),
    # Platform switches
    ("GET", "/platform"),
    ("PUT", "/platform/features/{key}"),
    ("PUT", "/platform/maintenance"),
    ("PUT", "/platform/announcement"),
    ("DELETE", "/platform/announcement"),
    # Accounts
    ("POST", "/users"),
    ("POST", "/users/bulk"),
    ("PATCH", "/users/{user_id}"),
    ("POST", "/users/{user_id}/password-reset"),
    ("GET", "/users/{user_id}/sessions"),
    ("DELETE", "/users/{user_id}/sessions/{session_id}"),
    # Exams
    ("GET", "/exams/{room_id}/control"),
    ("PATCH", "/exams/{room_id}"),
    ("PUT", "/exams/{room_id}/schedule"),
    ("POST", "/exams/{room_id}/start"),
    ("POST", "/exams/{room_id}/extend"),
    ("PUT", "/exams/{room_id}/lock"),
    ("GET", "/exams/{room_id}/results"),
    ("GET", "/exams/{room_id}/participants"),
    ("GET", "/exams/{room_id}/participants/{student_id}/submissions"),
    ("POST", "/exams/{room_id}/participants/{student_id}/remove"),
    ("POST", "/exams/{room_id}/participants/{student_id}/reinstate"),
    ("POST", "/exams/{room_id}/participants/{student_id}/submit"),
    # Meetings
    ("GET", "/meetings/{room_id}/events"),
    ("POST", "/meetings/{room_id}/participants/{peer_id}/remove"),
    # Queue
    ("POST", "/jobs/bulk"),
    ("POST", "/jobs/purge"),
    ("POST", "/jobs/{job_id}/cancel"),
)
EXPORTS = ("/exports/users.csv", "/exports/exams.csv", "/exports/exams/{room_id}/results.csv", "/exports/events.csv",
           "/exports/requests.csv")
_EXPORT_HEADERS = ("content-disposition", "cache-control", "x-content-type-options", "x-row-count", "x-truncated")


def build_router() -> APIRouter:
    router = APIRouter(prefix="/api/admin", tags=["classic"])
    for method, path in ROUTES:
        router.add_api_route(path, _pass_through(method, path), methods=[method], name=f"admin {method} {path}")
    for path in EXPORTS:
        router.add_api_route(path, _export(path), methods=["GET"], name=f"admin GET {path}")
    return router


def control_error(reply: V1Reply) -> Response:
    error = reply.error
    code = str(error.get("code") or "")
    body: dict[str, Any] = {"error": ADMIN_MESSAGES.get(code) or str(error.get("message") or "Request failed"),
                            "code": code}
    if error.get("details"):
        body["details"] = error["details"]
    response = ClassicJSONResponse(body, status_code=reply.status)
    if reply.headers.get("retry-after"):
        response.headers["Retry-After"] = reply.headers["retry-after"]
    return response


def _target(path: str, request: Request) -> str:
    return path.format(**{name: quote(str(value), safe="") for name, value in request.path_params.items()})


def _pass_through(method: str, path: str) -> Any:
    async def forward(request: Request) -> Response:
        body = None
        if method != "GET":
            try:
                body = await request.json()
            except ValueError:   # no body, or not JSON: v1 says what is missing
                body = {}
        reply = await Console(request).call(method, _target(path, request), json_body=body,
                                            params=dict(request.query_params) or None)
        if not reply.ok:
            return control_error(reply)
        if reply.status == 204:
            return classic_json({"ok": True})
        return classic_json(reply.body, reply.status)

    return forward


def _export(path: str) -> Any:
    async def download(request: Request) -> Response:
        status, headers, chunks = await V1Gateway(request).stream(
            "GET", f"/admin{_target(path, request)}", params=dict(request.query_params) or None)
        if status != 200:
            body = b"".join([chunk async for chunk in chunks])
            return control_error(V1Reply(status, json.loads(body or b"{}"), headers))
        kept = {name: headers[name] for name in _EXPORT_HEADERS if name in headers}
        return StreamingResponse(chunks, media_type="text/csv; charset=utf-8", headers=kept)

    return download
