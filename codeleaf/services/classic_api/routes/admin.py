"""Classic operations console (``web/admin.html`` + ``web/admin.js``) on top of the v1 admin API.

| classic route (under /api/admin)       | v1 route(s) (under /api/v1/admin)                                  |
|----------------------------------------|--------------------------------------------------------------------|
| POST   /auth/login                     | POST   /auth/sessions                                              |
| GET    /auth/me                        | GET    /auth/session                                               |
| POST   /auth/logout                    | DELETE /auth/sessions/current                                      |
| GET    /live                           | GET    /overview + GET /queue/settings                             |
| GET    /users                          | GET    /users                                                      |
| GET    /users/{id}                     | GET    /users/{id}                                                 |
| POST   /users/{id}/sign-out            | POST   /users/{id}/sessions/revoke                                 |
| POST   /users/{id}/status              | PUT    /users/{id}/status                                          |
| DELETE /users/{id}                     | DELETE /users/{id}                                                 |
| GET    /exams                          | GET    /exams (room counts included; + /users/{id} per mentor)     |
| GET    /exams/{id}                     | GET    /exams/{id} + /paper + /media + /jobs (+ mentor)            |
| GET    /exams/{id}/media/{media_id}    | GET    /exams/{id}/media (ownership) + GET /media/{media_id}       |
| POST   /exams/{id}/complete            | POST   /exams/{id}/end                                             |
| DELETE /exams/{id}                     | DELETE /exams/{id}                                                 |
| GET    /meetings                       | GET    /meetings (+ /meetings/{id} per occupied row, owners)       |
| GET    /meetings/{id}                  | GET    /meetings/{id} (+ owner and participant accounts)           |
| POST   /meetings/{id}/complete         | POST   /meetings/{id}/close (kept, closed, until it expires)       |
| DELETE /meetings/{id}                  | DELETE /meetings/{id}                                              |
| GET    /queue                          | GET    /jobs + /jobs/stats + /queue/settings                       |
| POST   /queue/drain                    | POST   /queue/drain                                                |
| GET    /queue/settings                 | GET    /queue/settings                                             |
| POST   /queue/settings                 | PATCH  /queue/settings                                             |
| GET    /jobs/{id}                      | GET    /jobs/{id}                                                  |
| POST   /jobs/{id}/retry                | POST   /jobs/{id}/retry                                            |
| GET    /rate-limits                    | GET    /rate-limits                                                |
| POST   /rate-limits                    | PATCH  /rate-limits                                                |
| GET    /requests                       | GET    /requests/summary + /requests/failures + /requests (pages   |
|                                        |        scanned until the classic filters fill the page)            |
| GET    /services                       | GET    /services                                                   |
| GET    /audit                          | GET    /audit                                                      |
| GET    /settings                       | GET    /auth/session + /queue/settings                             |

Sign-in bridge: v1 sets the ``codeleaf_admin`` cookie on ``/api/v1/admin``; the classic
console calls ``/api/admin``, so the relayed cookie's path is rewritten to ``/api/admin``
(still HttpOnly, SameSite=Strict). The console's ``X-CSRF-Token`` header is forwarded on
every v1 call. All checks (session, role, CSRF) are made by the v1 routes.

Request telemetry records the v1 calls each classic request makes; request rows are shown
with the classic route they serve (see :data:`CLASSIC_ROUTES`), as the old console did.
The classic workspace rate-limit rules map onto v1 rules (see :data:`CLASSIC_RULES`).
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from collections.abc import Awaitable
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from codeleaf.common.pagination import encode_cursor
from codeleaf.services.classic_api.gateway import ClassicJSONResponse, V1Gateway, V1Reply, classic_json
from codeleaf.services.classic_api.routes.exam_shapes import (
    CLASSIC_TYPES,
    classic_participant,
    classic_question,
    classic_submission,
    epoch,
)

CSRF_HEADER = "X-CSRF-Token"
ADMIN_COOKIE_PATH_V1 = "Path=/api/v1/admin"
ADMIN_COOKIE_PATH_CLASSIC = "Path=/api/admin"

ADMIN_MESSAGES = {
    "ADMIN_AUTH_REQUIRED": "Administrator authentication required",
    "ADMIN_FORBIDDEN": "Administrator permission denied",
    "ADMIN_CSRF_FAILED": "Administrator CSRF validation failed",
}

#: Classic rate-limit rule -> (v1 rules it sets, label the old console showed).
CLASSIC_RULES: dict[str, tuple[tuple[str, ...], str]] = {
    "workspace.run": (("execution.run",), "running code"),
    "workspace.query": (("playground.query",), "running queries"),
    "exam.run": (("exam.run",), "running code"),
    "exam.query": (("exam.query",), "running queries"),
    "exam.submit": (("exam.submit",), "submitting"),
}
RULE_LIMITS = {"burst": (1, 100), "every": (0.5, 600.0)}
QUEUE_INT_SETTINGS = ("slots", "leaseSeconds", "maxAttempts")
QUEUE_SETTING_KEYS = (*QUEUE_INT_SETTINGS, "enabled")
FAILURE_HOURS = (1, 6, 24, 72, 168)
#: Most v1 request-log pages (of 500 rows) one classic /requests call reads to fill a filtered page.
REQUEST_SCAN_PAGES = 10
PROCESS_FIELDS = ("avgMs", "cpuCount", "cpuPercent", "cpuSeconds", "instance", "loadAverage", "memoryAvailableBytes",
                  "memoryLimitMb", "memoryTotalBytes", "pid", "platform", "python", "region", "requestsServed",
                  "rssBytes", "serverErrorsServed", "startedAt", "threads", "uptimeSeconds")

#: v1 route template -> the classic route (Flask style) the classic UI called for it.
CLASSIC_ROUTES: dict[str, str] = {
    "POST /api/v1/auth/signup": "/api/auth/register",
    "POST /api/v1/auth/signup/verify": "/api/auth/verify-email",
    "POST /api/v1/auth/signup/resend": "/api/auth/resend-verification",
    "POST /api/v1/auth/sessions": "/api/auth/login",
    "DELETE /api/v1/auth/sessions/current": "/api/auth/logout",
    "GET /api/v1/auth/session": "/api/auth/me",
    "POST /api/v1/auth/password/forgot": "/api/auth/forgot-password",
    "POST /api/v1/auth/password/reset": "/api/auth/reset-password",
    "PUT /api/v1/auth/password": "/api/auth/change-password",
    "GET /api/v1/colleges": "/api/auth/colleges",
    "GET /api/v1/users/me": "/api/auth/profile",
    "PATCH /api/v1/users/me": "/api/auth/profile",
    "DELETE /api/v1/users/me": "/api/auth/account",
    "GET /api/v1/users": "/api/auth/search",
    "GET /api/v1/users/{user_id}": "/api/auth/profile/<user_id>",
    "POST /api/v1/analytics/launches": "/api/analytics/launch",
    "POST /api/v1/analytics/heartbeats": "/api/analytics/heartbeat",
    "GET /api/v1/analytics/summary": "/api/analytics",
    "POST /api/v1/assistant/reviews": "/api/ai/editor-assist",
    "POST /api/v1/executions": "/api/sandbox/run",
    "GET /api/v1/executions/health": "/api/sandbox/health",
    "GET /api/v1/jobs/{job_id}": "/api/jobs/<job_id>",
    "POST /api/v1/mongo/queries": "/api/query",
    "GET /api/v1/mongo/snippets": "/api/snippets",
    "GET /api/v1/mongo/collections": "/api/collections",
    "GET /api/v1/mongo/collections/{name}/sample": "/api/sample/<collection>",
    "GET /api/v1/mongo/collections/{name}/schema": "/api/schema/<collection>",
    "POST /api/v1/sql/queries": "/api/sql/run",
    "GET /api/v1/sql/tables": "/api/sql/tables",
    "POST /api/v1/meetings": "/api/meeting/create",
    "POST /api/v1/meetings/reservations": "/api/meeting/new-id",
    "GET /api/v1/meetings/{room_id}": "/api/meeting/status/<room_id>",
    "POST /api/v1/meetings/{room_id}/participants": "/api/meeting/join",
    "DELETE /api/v1/meetings/{room_id}/participants/{peer_id}": "/api/meeting/leave",
    "POST /api/v1/meetings/{room_id}/end": "/api/meeting/end",
    "POST /api/v1/meetings/{room_id}/events": "/api/meeting/event",
    "GET /api/v1/meetings/{room_id}/peers": "/api/meeting/peers",
    "POST /api/v1/room-ids": "/api/exam/new-room-id",
    "POST /api/v1/exams": "/api/exam/room/create",
    "GET /api/v1/exams/{exam_id}": "/api/exam/room/<room_id>",
    "DELETE /api/v1/exams/{exam_id}": "/api/exam/room/<room_id>",
    "GET /api/v1/exams/{exam_id}/archive": "/api/exam/room/<room_id>/archive",
    "GET /api/v1/exams/{exam_id}/archive/download": "/api/exam/room/<room_id>/archive/download",
    "POST /api/v1/exams/{exam_id}/datasets": "/api/exam/room/<room_id>/dataset",
    "DELETE /api/v1/exams/{exam_id}/datasets/{dataset_id}": "/api/exam/room/<room_id>/dataset/<dataset_id>",
    "GET /api/v1/exams/{exam_id}/datasets/{dataset_id}/schema":
        "/api/exam/room/<room_id>/dataset/<dataset_id>/schema",
    "POST /api/v1/exams/{exam_id}/emails": "/api/exam/room/<room_id>/email-details",
    "POST /api/v1/exams/{exam_id}/end": "/api/exam/room/<room_id>/end",
    "GET /api/v1/exams/{exam_id}/leaderboard": "/api/exam/room/<room_id>/leaderboard",
    "POST /api/v1/exams/{exam_id}/lock": "/api/exam/room/<room_id>/lock",
    "POST /api/v1/exams/{exam_id}/unlock": "/api/exam/room/<room_id>/lock",
    "GET /api/v1/exams/{exam_id}/participants": "/api/exam/room/<room_id>/kicked",
    "POST /api/v1/exams/{exam_id}/participants": "/api/exam/room/<room_id>/join",
    "DELETE /api/v1/exams/{exam_id}/participants/{student_id}": "/api/exam/room/<room_id>/student/<student_id>",
    "POST /api/v1/exams/{exam_id}/participants/{student_id}/finish":
        "/api/exam/room/<room_id>/student/<student_id>/finish",
    "POST /api/v1/exams/{exam_id}/participants/{student_id}/reinstate":
        "/api/exam/room/<room_id>/student/<student_id>/reallow",
    "POST /api/v1/exams/{exam_id}/participants/{student_id}/withdraw":
        "/api/exam/room/<room_id>/student/<student_id>/self-kick",
    "GET /api/v1/exams/{exam_id}/participants/{student_id}/submissions":
        "/api/exam/room/<room_id>/student/<student_id>/submissions",
    "POST /api/v1/proctoring/exams/{room_id}/participants/{student_id}/violations":
        "/api/exam/room/<room_id>/student/<student_id>/violation",
    "POST /api/v1/exams/{exam_id}/queries": "/api/exam/room/<room_id>/query",
    "POST /api/v1/exams/{exam_id}/runs": "/api/exam/room/<room_id>/run",
    "POST /api/v1/exams/{exam_id}/submissions": "/api/exam/room/<room_id>/submit",
    "PUT /api/v1/exams/{exam_id}/questions": "/api/exam/room/<room_id>/questions",
    "GET /api/v1/exams/{exam_id}/questions/{question_id}/answer-key":
        "/api/exam/room/<room_id>/question/<question_id>/expected-preview",
    "PUT /api/v1/exams/{exam_id}/questions/{question_id}/answer-key": "/api/exam/room/<room_id>/freeze",
    "PUT /api/v1/exams/{exam_id}/schedule": "/api/exam/room/<room_id>/schedule",
    "PATCH /api/v1/exams/{exam_id}/settings": "/api/exam/room/<room_id>/settings",
    "POST /api/v1/exams/{exam_id}/start": "/api/exam/room/<room_id>/start",
    "GET /api/v1/exams/{exam_id}/status": "/api/exam/room/<room_id>/status",
    "POST /api/v1/exams/{exam_id}/test-case-outputs": "/api/exam/room/<room_id>/generate_test_cases",
    "POST /api/v1/exams/{exam_id}/warmup": "/api/exam/room/<room_id>/warmup",
    "GET /api/v1/media/{media_id}": "/api/exam/room/<room_id>/media/<media_id>",
    "POST /api/v1/webhooks/exam-timer": "/api/exam/timer",
    "POST /api/v1/jobs/drain": "/api/exam/grading/drain",
}
#: v1 routes whose classic route used another HTTP method.
CLASSIC_METHODS: dict[str, str] = {
    "DELETE /api/v1/auth/sessions/current": "POST", "PUT /api/v1/auth/password": "POST",
    "PATCH /api/v1/users/me": "PUT", "DELETE /api/v1/meetings/{room_id}/participants/{peer_id}": "POST",
    "PUT /api/v1/exams/{exam_id}/questions": "POST",
    "PUT /api/v1/exams/{exam_id}/questions/{question_id}/answer-key": "POST",
    "PUT /api/v1/exams/{exam_id}/schedule": "POST", "PATCH /api/v1/exams/{exam_id}/settings": "POST",
}
#: Classic placeholder -> the v1 path parameter that carries its value.
_PARAM_ALIASES = {"room_id": "exam_id", "collection": "name"}
_ADMIN_V1_PREFIX = "/api/v1/admin"


# Small helpers ---------------------------------------------------------------------------
def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _body(reply: V1Reply) -> dict[str, Any]:
    return reply.body if isinstance(reply.body, dict) else {}


def _items(reply: V1Reply) -> list[dict[str, Any]]:
    return [row for row in _body(reply).get("items", []) if isinstance(row, dict)] if reply.ok else []


def _is_moment(value: str) -> bool:
    try:
        datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def page_params(before: str | None) -> dict[str, str]:
    """The classic ``before`` value as v1 paging: an ISO time stays ``before``; anything else is
    the v1 cursor this adapter handed out as ``nextBefore``."""
    before = str(before or "").strip()
    if not before:
        return {}
    return {"before": before} if _is_moment(before) else {"cursor": before}


def _int_arg(raw: Any, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(int(raw), high))
    except (TypeError, ValueError):
        return default


def subject_parts(subject: str) -> tuple[str, str]:
    """``user:<id>`` / ``ip:<addr>`` telemetry subject -> (user id, ip)."""
    subject = str(subject or "")
    if subject.startswith("user:"):
        return subject[5:], ""
    if subject.startswith("ip:"):
        return "", subject[3:]
    return "", ""


def _template_regex(template: str) -> re.Pattern[str]:
    parts = re.split(r"(\{[^}]+\})", template)
    pattern = "".join(f"(?P<{p[1:-1]}>[^/]+)" if p.startswith("{") else re.escape(p) for p in parts)
    return re.compile(f"^{pattern}$")


_ROUTE_PATTERNS = {key: _template_regex(key.split(" ", 1)[1]) for key in CLASSIC_ROUTES}


def classic_route(method: str, route: str) -> str:
    """The classic route template for a v1 route template (unchanged when there is none)."""
    template = CLASSIC_ROUTES.get(f"{method} {route}")
    if template:
        return template
    if route.startswith(_ADMIN_V1_PREFIX):
        return "/api/admin" + route[len(_ADMIN_V1_PREFIX):]
    return route


def classic_path(method: str, route: str, path: str) -> str:
    """The classic path for one v1 request: the classic route with this request's parameters."""
    key = f"{method} {route}"
    template = CLASSIC_ROUTES.get(key)
    if not template:
        if path.startswith(_ADMIN_V1_PREFIX):
            return "/api/admin" + path[len(_ADMIN_V1_PREFIX):]
        return path
    match = _ROUTE_PATTERNS[key].match(path)
    values = match.groupdict() if match else {}
    for classic, v1 in _PARAM_ALIASES.items():
        if classic not in values and v1 in values:
            values[classic] = values[v1]
    return re.sub(r"<([^>]+)>", lambda m: values.get(m.group(1), f"<{m.group(1)}>"), template)


def classic_route_name(name: str) -> str:
    """``"METHOD /api/v1/..."`` route-table names as ``"METHOD /api/..."`` (the classic method)."""
    method, _, route = str(name or "").partition(" ")
    if not route:
        return name
    return f"{CLASSIC_METHODS.get(name, method)} {classic_route(method, route)}"


def classic_route_template(name: str) -> str:
    """``"METHOD /api/v1/..."`` as the bare classic route template (the old failure table had no method)."""
    method, _, route = str(name or "").partition(" ")
    return classic_route(method, route) if route else name


# Errors ----------------------------------------------------------------------------------
def admin_error(reply: V1Reply, *, not_found: str | None = None, invalid: str | None = None) -> JSONResponse:
    """A v1 failure as the classic console answered it."""
    error = reply.error
    code = str(error.get("code") or "")
    message = str(error.get("message") or "Request failed")
    if code in ADMIN_MESSAGES:
        body: dict[str, Any] = {"error": ADMIN_MESSAGES[code], "code": code}
        status = reply.status
    elif reply.status == 404 and not_found:
        body, status = {"error": not_found}, 404
    elif reply.status in (400, 409, 422):
        body, status = {"error": invalid or message}, 400
    else:
        body, status = {"error": message}, reply.status
    response = ClassicJSONResponse(body, status_code=status)
    if reply.headers.get("retry-after"):
        response.headers["Retry-After"] = reply.headers["retry-after"]
    return response


def _first_failure(*replies: V1Reply) -> V1Reply | None:
    for reply in replies:
        if not reply.ok and reply.error.get("code") in ADMIN_MESSAGES:
            return reply
    return None


def relay_admin_cookies(reply: V1Reply, response: Response) -> Response:
    """Relay the v1 admin cookie, scoped to the classic console's API path."""
    for cookie in reply.set_cookies:
        response.headers.append("set-cookie", cookie.replace(ADMIN_COOKIE_PATH_V1, ADMIN_COOKIE_PATH_CLASSIC))
    return response


# Shapers: auth ---------------------------------------------------------------------------
def session_view(body: dict[str, Any]) -> dict[str, Any]:
    return {"authenticated": True, "admin": body.get("admin") or {}, "csrfToken": body.get("csrfToken")}


def login_error(reply: V1Reply) -> JSONResponse:
    code = reply.error.get("code")
    if reply.status == 429:
        response = ClassicJSONResponse({"error": "Too many administrator login attempts. Try again later."}, 429)
        if reply.headers.get("retry-after"):
            response.headers["Retry-After"] = reply.headers["retry-after"]
        return response
    if code == "ADMIN_NOT_CONFIGURED" or reply.status == 503:
        return ClassicJSONResponse({"error": "Admin credentials are not configured on the server."}, 503)
    if reply.status in (401, 422, 400):
        return ClassicJSONResponse({"error": "Invalid administrator credentials."}, 401)
    return admin_error(reply)


# Shapers: requests -----------------------------------------------------------------------
def request_row(row: dict[str, Any], accounts: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    """One v1 request-log row in the classic shape (classic path, user id and ip split out)."""
    user_id, ip = subject_parts(row.get("subject", ""))
    account = (accounts or {}).get(user_id) or {}
    method = str(row.get("method") or "")
    route = str(row.get("route") or "")
    error = re.sub(r"^[A-Z][A-Z0-9_]+: ", "", str(row.get("error") or ""))  # the classic body had no code prefix
    return {"at": row.get("at"), "correlationId": row.get("cid"), "email": account.get("email") or "",
            "error": error, "instance": row.get("instance"), "ip": ip,
            "method": CLASSIC_METHODS.get(f"{method} {route}", method),
            "ms": row.get("ms"), "name": account.get("name") or "",
            "path": classic_path(method, route, str(row.get("path") or "")), "region": "",
            "route": classic_route(method, route), "status": row.get("status"), "userId": user_id}


def route_stats(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"avgMs": r.get("avgMs"), "count": r.get("count"), "errors": r.get("failures", 0), "maxMs": r.get("maxMs"),
             "p95Ms": r.get("p95Ms"), "route": classic_route_name(r.get("route", ""))} for r in rows]


def request_summary(body: dict[str, Any] | None) -> dict[str, Any]:
    if not body:
        return {"available": False}
    return {
        "activeUsers": body.get("activeCallers"), "available": True, "avgMs": body.get("avgMs"),
        "errorRate": body.get("errorRate"), "errors": body.get("failures"), "p50Ms": body.get("p50Ms"),
        "p95Ms": body.get("p95Ms"), "p99Ms": body.get("p99Ms"), "percentileSample": body.get("requests"),
        "requests": body.get("requests"), "requestsPerMinute": body.get("requestsPerMinute"),
        "routes": route_stats(body.get("routes") or []), "serverErrors": body.get("serverErrors"),
        "slowest": route_stats(body.get("slowest") or []),
        "statuses": body.get("statuses") or body.get("statusClasses") or {},
        "timeline": [{"avg": p.get("avgMs"), "errors": p.get("failures"), "p95": p.get("p95Ms"),
                      "requests": p.get("requests"), "t": p.get("t")} for p in body.get("timeline") or []],
        "windowMinutes": int(body.get("windowSeconds") or 0) // 60,
    }


def failure_accounts(failures: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Name and e-mail of the failing callers the v1 failure report already resolved."""
    accounts = {}
    for caller in failures.get("byCaller") or []:
        user_id, _ = subject_parts(caller.get("subject", ""))
        if user_id and caller.get("user"):
            accounts[user_id] = caller["user"]
    return accounts


def wanted_row(row: dict[str, Any], *, status_filter: str, path: str, since: datetime) -> bool:
    """The classic failure filters on a classic-shaped row: window, 4xx/5xx and path contains."""
    status = int(row.get("status") or 0)
    if status < 400 or (status_filter == "4xx" and status >= 500) or (status_filter == "5xx" and status < 500):
        return False
    if path and path not in str(row.get("path") or ""):
        return False
    moment = _moment(row.get("at"))
    return moment is None or moment >= since


def row_cursor(row: dict[str, Any]) -> str:
    """A v1 request-log cursor that continues right after ``row``."""
    return encode_cursor({"before": row.get("at"), "id": row.get("id")})


def _moment(value: Any) -> datetime | None:
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def failure_report(failures: dict[str, Any], log: dict[str, Any], status_filter: str,
                   accounts: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    accounts = {**failure_accounts(failures), **(accounts or {})}
    by_user = []
    for caller in failures.get("byCaller") or []:
        user_id, _ = subject_parts(caller.get("subject", ""))
        user = caller.get("user") or {}
        by_user.append({"count": caller.get("count"), "email": user.get("email") or "", "last": caller.get("last"),
                        "name": user.get("name") or "", "serverErrors": caller.get("serverErrors", 0),
                        "userId": user_id})
    by_route = [{"count": r.get("count"), "last": r.get("last"), "route": classic_route_template(r.get("route", "")),
                 "status": r.get("status")} for r in failures.get("byRoute") or []]
    items = [request_row(row, accounts) for row in log.get("items") or []]
    if status_filter == "4xx":
        items = [row for row in items if int(row.get("status") or 0) < 500]
    return {"available": True, "byRoute": by_route, "byUser": by_user, "hours": failures.get("hours"),
            "items": items, "nextBefore": log.get("nextCursor")}


# Shapers: process and queue --------------------------------------------------------------
def process_view(snapshot: dict[str, Any] | None) -> dict[str, Any]:
    snapshot = snapshot or {}
    view = {key: snapshot.get(key) for key in PROCESS_FIELDS}
    view["errorsServed"] = snapshot.get("failuresServed")
    return view


def instance_view(snapshot: dict[str, Any]) -> dict[str, Any]:
    return {**process_view(snapshot), "_id": snapshot.get("instance"), "lastSeen": snapshot.get("lastSeen")}


def queue_settings_view(body: dict[str, Any]) -> dict[str, Any]:
    keys = (*QUEUE_SETTING_KEYS, "source", "updatedAt", "updatedBy")
    return {key: body.get(key) for key in keys}


def queue_limits(body: dict[str, Any]) -> dict[str, list[int]]:
    return {name: [limit.get("min"), limit.get("max")] for name, limit in (body.get("limits") or {}).items()}


def queue_stats(stats: dict[str, Any] | None, settings: dict[str, Any] | None) -> dict[str, Any]:
    if not stats:
        return {}
    return {
        "activeByKind": stats.get("byKind") or {},
        "byStatus": {state: n for state, n in (stats.get("byState") or {}).items() if n},
        "finishedInWindow": stats.get("finishedInWindow", 0),
        "oldestWaitingSeconds": stats.get("oldestWaitingSeconds", 0),
        "queued": stats.get("queued", 0),
        "recent": [{"avgRunMs": r.get("avgRunMs"), "avgWaitMs": r.get("avgWaitMs"), "count": r.get("count"),
                    "kind": r.get("kind"), "maxRunMs": r.get("maxRunMs"), "maxWaitMs": r.get("maxWaitMs"),
                    "status": r.get("state")} for r in stats.get("recentByKind") or []],
        "runningNow": stats.get("running", 0),
        "settings": {**queue_settings_view(settings or {}),
                     "startWindowSeconds": (settings or {}).get("startWindowSeconds")},
        "slots": stats.get("slots"),
        "throughputPerMinute": stats.get("throughputPerMinute"),
        "windowMinutes": int(stats.get("windowSeconds") or 0) // 60,
    }


def job_row(job: dict[str, Any]) -> dict[str, Any]:
    """A v1 job (summary or detail) in the classic queue's shape."""
    error = job.get("error")
    row = {key: value for key, value in job.items() if key not in {"state", "error", "serialKey", "result"}}
    row.update({"status": job.get("state"), "serial": job.get("serialKey"),
                "error": error.get("message") if isinstance(error, dict) else error})
    return row


def check_queue_settings(body: dict[str, Any]) -> tuple[dict[str, Any], str | None]:
    """The classic validation (and messages); unknown keys are ignored as before."""
    changes: dict[str, Any] = {}
    for key in QUEUE_INT_SETTINGS:
        if key not in body:
            continue
        value = body[key]
        if value is None:
            changes[key] = None
            continue
        try:
            number = int(value)
        except (TypeError, ValueError):
            return {}, f"{key} must be a whole number"
        changes[key] = number
    if "enabled" in body:
        value = body["enabled"]
        if value is not None and not isinstance(value, bool):
            return {}, "enabled must be true or false"
        changes["enabled"] = value
    return changes, None


# Shapers: rate limits --------------------------------------------------------------------
def classic_rules(snapshot: dict[str, Any]) -> dict[str, dict[str, Any]]:
    rules, defaults = snapshot.get("rules") or {}, snapshot.get("defaults") or {}
    out = {}
    for name, (targets, label) in CLASSIC_RULES.items():
        rule = rules.get(targets[0]) or defaults.get(targets[0])
        if not rule:
            continue
        custom = any((rules.get(t) or {}).get(k) != (defaults.get(t) or {}).get(k)
                     for t in targets for k in ("burst", "every"))
        out[name] = {"burst": int(rule["burst"]), "every": float(rule["every"]), "custom": custom, "label": label}
    return out


def rate_limit_snapshot(snapshot: dict[str, Any]) -> dict[str, Any]:
    return {"enabled": snapshot.get("enabled"), "rules": classic_rules(snapshot),
            "updatedAt": snapshot.get("updatedAt"), "updatedBy": snapshot.get("updatedBy")}


def rate_limit_view(snapshot: dict[str, Any]) -> dict[str, Any]:
    blocked = []
    for row in snapshot.get("blockedLastHour") or []:
        user_id, _ = subject_parts(row.get("subject", ""))
        route = str(row.get("route") or "")
        blocked.append({"count": row.get("count"), "email": "", "last": row.get("last"),
                        "route": classic_route_name(route) if " " in route else route, "userId": user_id})
    return {**rate_limit_snapshot(snapshot), "blockedLastHour": blocked,
            "limits": {key: list(bounds) for key, bounds in RULE_LIMITS.items()}}


def check_rate_limits(body: dict[str, Any]) -> tuple[dict[str, Any], str | None]:
    """The classic validation and messages, then the v1 PATCH body."""
    patch: dict[str, Any] = {}
    if "enabled" in body:
        if not isinstance(body["enabled"], bool):
            return {}, "enabled must be true or false"
        patch["enabled"] = body["enabled"]
    rules: dict[str, Any] = {}
    raw_rules = body.get("rules") or {}
    if not isinstance(raw_rules, dict):
        return {}, "rules must be an object"
    for name, rule in raw_rules.items():
        if name not in CLASSIC_RULES:
            return {}, f"Unknown rule {name}"
        targets = CLASSIC_RULES[name][0]
        if rule is None:
            rules.update({target: None for target in targets})
            continue
        clean: dict[str, Any] = {}
        for key, (low, high) in RULE_LIMITS.items():
            if key not in rule:
                continue
            try:
                value = float(rule[key]) if key == "every" else int(rule[key])
            except (TypeError, ValueError):
                return {}, f"{name}.{key} must be a number"
            if not low <= value <= high:
                return {}, f"{name}.{key} must be between {low} and {high}"
            clean[key] = value
        if clean:
            rules.update({target: clean for target in targets})
    if rules:
        patch["rules"] = rules
    return patch, None


def fill_rules(patch: dict[str, Any], snapshot: dict[str, Any]) -> dict[str, Any]:
    """v1 needs both burst and every for a rule; the classic API took either."""
    current = snapshot.get("rules") or {}
    for name, rule in (patch.get("rules") or {}).items():
        if rule is not None:
            patch["rules"][name] = {"burst": rule.get("burst", (current.get(name) or {}).get("burst")),
                                    "every": rule.get("every", (current.get(name) or {}).get("every"))}
    return patch


#: v1 audit actions under the names the classic console recorded.
CLASSIC_AUDIT_ACTIONS = {
    "admin.sign_in": "admin_login", "admin.sign_out": "admin_logout", "user.revoke_sessions": "admin_sign_out_user",
    "user.set_status": "admin_set_user_status", "user.delete": "admin_delete_user", "exam.end": "admin_complete_exam",
    "exam.purge": "admin_delete_exam", "meeting.close": "admin_complete_meeting",
    "meeting.delete": "admin_delete_meeting", "job.retry": "admin_job_retry", "queue.drain": "admin_queue_drain",
    "queue.update_settings": "admin_queue_settings", "rate_limits.update": "admin_rate_limits",
}


def audit_row(entry: dict[str, Any]) -> dict[str, Any]:
    action = str(entry.get("action") or "")
    return {**entry, "action": CLASSIC_AUDIT_ACTIONS.get(action, action)}


# Shapers: overview, users ----------------------------------------------------------------
DEFAULT_PREFERENCES = {"emailNotifications": True, "assessmentReminders": True, "profileVisibility": "members"}


def live_view(body: dict[str, Any], settings: dict[str, Any] | None) -> dict[str, Any]:
    counts = body.get("counts") or {}
    users, exams, meetings = counts.get("users") or {}, counts.get("exams") or {}, counts.get("meetings") or {}
    return {
        "counts": {
            "users": users.get("users"), "activeSessions": users.get("activeSessions"),
            "onlineUsers": users.get("onlineUsers"), "newUsers24h": users.get("newUsers24h"),
            "examRooms": exams.get("exams"), "liveExams": exams.get("live"), "waitingExams": exams.get("waiting"),
            "examParticipants": exams.get("participants"), "openMeetings": meetings.get("open"),
            "meetingParticipants": meetings.get("openParticipants", meetings.get("participants", 0))
            if counts.get("meetings") is not None else None,
        },
        "requests": request_summary(body.get("requests")),
        "queue": queue_stats(body.get("jobs"), settings),
        "process": process_view(body.get("process")),
        "instances": [instance_view(i) for i in body.get("instances") or []],
        "asOf": body.get("asOf"),
    }


def user_row(row: dict[str, Any]) -> dict[str, Any]:
    item = {key: row.get(key) for key in ("id", "name", "email", "college", "status", "createdAt", "emailVerified",
                                          "providers", "activeSessions", "online", "lastSeenAt", "requests7d",
                                          "lastRequestAt")}
    item["failed7d"] = row.get("failures7d", 0)
    if row.get("avatar"):
        item["avatar"] = row["avatar"]
    return item


def user_page(body: dict[str, Any], limit: int) -> dict[str, Any]:
    cursor = body.get("nextCursor")
    return {"items": [user_row(r) for r in body.get("items") or []],
            "meta": {"limit": limit, "hasMore": bool(cursor), "nextCursor": cursor, "total": body.get("total")}}


def user_detail(body: dict[str, Any], user_id: str) -> dict[str, Any]:
    user = dict(body.get("user") or {})
    profile = {k: v for k, v in (body.get("profile") or {}).items() if v not in ("", [], None)}
    if profile.get("preferences") == DEFAULT_PREFERENCES:
        profile.pop("preferences")  # the old account document had no preferences until they were changed
    user = {"_id": user.pop("id", user_id), **user, **profile}
    sessions = body.get("sessions") or []
    activity = [request_row(r, {user_id: {"name": user.get("name"), "email": user.get("email")}})
                for r in body.get("activity") or []]
    totals = body.get("totals") or {}
    now = _now_iso()[:19]
    return {
        "user": user,
        "sessions": sessions,
        "identities": [],
        "authEvents": body.get("authEvents") or [],
        "examsHosted": [{"id": e.get("roomId"), "title": e.get("title"), "status": e.get("status"),
                         "createdAt": e.get("createdAt"), "startedAt": e.get("startedAt"), "endedAt": e.get("endedAt")}
                        for e in body.get("examsHosted") or []],
        "examsJoined": [{"roomId": e.get("roomId"), "studentId": e.get("studentId"),
                         "name": e.get("name") or user.get("name"),
                         "rollNo": e.get("rollNo"), "score": e.get("score"), "answered": e.get("answered"),
                         "correct": e.get("correct"), "finished": e.get("finished"), "kicked": bool(e.get("removed")),
                         "joinedAt": e.get("joinedAt")} for e in body.get("examsJoined") or []],
        "meetingsHosted": [{"id": m.get("roomId"), "title": m.get("title"), "isOpen": m.get("isOpen"),
                            "createdAt": m.get("createdAt"), "endedAt": m.get("endedAt", "")}
                           for m in body.get("meetings") or [] if m.get("ownerAccountId") == user_id],
        "jobs": [job_row(j) for j in body.get("jobs") or []],
        "activity": {"failed": [r for r in activity if int(r.get("status") or 0) >= 400], "recent": activity,
                     "totals": {"failed7d": totals.get("failures7d", 0), "requests7d": totals.get("requests7d", 0)}},
        "activeSessions": sum(1 for s in sessions if str(s.get("expiresAt") or "")[:19] > now),
    }


# Shapers: exams --------------------------------------------------------------------------
def exam_row(summary: dict[str, Any], mentor: dict[str, Any]) -> dict[str, Any]:
    """One v1 admin exam row (which carries the room's answer and removal counts) as before."""
    return {
        "id": summary.get("roomId"), "title": summary.get("title") or "Untitled",
        "status": summary.get("status") or "unknown", "mentorId": summary.get("mentorId") or "", "mentor": mentor,
        "createdAt": summary.get("createdAt"), "startedAt": summary.get("startedAt"), "endedAt": summary.get("endedAt"),
        "scheduledStart": summary.get("scheduledStartAt"), "duration": summary.get("durationMinutes"),
        "questionCount": summary.get("questionCount", 0),
        "questionTypes": sorted({CLASSIC_TYPES.get(t, t) for t in summary.get("questionTypes") or []}),
        "participantCount": summary.get("participantCount", 0),
        "submissions": int(summary.get("answered") or 0), "kicked": int(summary.get("removed") or 0),
        "fullscreenMode": bool(summary.get("fullscreenRequired")),
        "blockCopyPaste": bool(summary.get("blockCopyPaste")),
    }


def answer_entry(record: dict[str, Any], titles: dict[str, Any]) -> dict[str, Any]:
    """One v1 submission record as the classic per-question submission entry."""
    question_id = str(record.get("questionId") or "")
    return {"questionId": question_id, "questionTitle": titles.get(question_id, question_id),
            **classic_submission(record)}


def participant_row(p: dict[str, Any], titles: dict[str, Any] | None = None) -> dict[str, Any]:
    """A v1 admin roster entry as the classic console's student row (answers included)."""
    row = classic_participant(p)
    if p.get("accountId"):
        row["accountId"] = p["accountId"]
    answers = [answer_entry(r, titles or {}) for r in p.get("submissions") or []]
    row.update({"score": p.get("score"), "answered": p.get("answered"), "correct": p.get("correct"),
                "lastSubmissionAt": epoch(p.get("lastSubmissionAt")), "kicked": p.get("removed") or None,
                "submissions": answers,
                "submissionCount": len(answers) if "submissions" in p else int(p.get("answered") or 0)})
    return row


def frozen_text(value: Any) -> str:
    """A frozen answer as the JSON text the old room stored (Mongo ids as ``{"$oid": ...}``, last)."""
    if isinstance(value, list):
        value = [{**{k: v for k, v in doc.items() if k != "_id"},
                  **({"_id": {"$oid": doc["_id"]}} if isinstance(doc.get("_id"), str) else
                     {"_id": doc["_id"]} if "_id" in doc else {})} if isinstance(doc, dict) else doc
                 for doc in value]
    return json.dumps(value, default=str)


def exam_telemetry(totals: dict[str, Any]) -> dict[str, Any]:
    """The v1 whole-room totals under the classic telemetry names."""
    return {"participants": totals.get("participants", 0), "submissionCount": totals.get("answered", 0),
            "finished": totals.get("finished", 0), "kicked": totals.get("removed", 0),
            "flagged": totals.get("flagged", 0), "fullscreenExits": totals.get("fullscreenExits", 0),
            "copyPasteAttempts": totals.get("copyPasteAttempts", 0), "averageScore": totals.get("averageScore")}


def exam_detail(room_id: str, detail: dict[str, Any], paper: dict[str, Any], media: list[dict[str, Any]],
                jobs: list[dict[str, Any]], mentor: dict[str, Any]) -> dict[str, Any]:
    exam, settings = detail.get("exam") or {}, detail.get("settings") or {}
    questions = paper.get("questions") or []
    titles = {str(q.get("id")): q.get("title") or q.get("name") or q.get("id") for q in questions}
    used_in = {}
    for q in questions:
        for item in q.get("media") or []:
            used_in.setdefault(str(item.get("id")), str(q.get("id")))
    room = {"_id": exam.get("roomId", room_id), "title": exam.get("title"), "status": exam.get("status"),
            "mentorId": exam.get("mentorId"), "createdAt": exam.get("createdAt"), "startedAt": exam.get("startedAt"),
            "endedAt": exam.get("endedAt"), "scheduledStartAt": exam.get("scheduledStartAt"),
            "duration": settings.get("durationMinutes", exam.get("durationMinutes")), "timed": settings.get("timed"),
            "fullscreenMode": settings.get("fullscreenRequired"), "blockCopyPaste": settings.get("blockCopyPaste"),
            "maxFullscreenExits": settings.get("maxFullscreenExits"),
            "maxCopyPasteAttempts": settings.get("maxCopyPasteAttempts"),
            "revealHiddenFailures": settings.get("revealHiddenFailures"), "locked": exam.get("locked"),
            "endReason": exam.get("endReason"), "paperVersion": paper.get("paperVersion"),
            "paperAudit": paper.get("paperAudit") or []}
    total, page, size = int(detail.get("total") or 0), int(detail.get("page") or 1), int(detail.get("limit") or 25)
    datasets = [{**{k: v for k, v in ds.items() if k != "datasetId"}, "id": ds.get("datasetId"),
                 "docCount": ds.get("docCount", len(ds.get("sample") or [])), "sample": ds.get("sample") or []}
                for ds in paper.get("datasets") or []]
    room_key = room.get("_id") or room_id
    media_rows = []
    for m in media:
        question_id = (m.get("questions") or [{}])[0].get("id") if m.get("questions") else used_in.get(m.get("id"))
        media_rows.append({"id": m.get("id"), "questionId": question_id,
                           "questionTitle": titles.get(str(question_id), question_id), "filename": m.get("name"),
                           "contentType": m.get("mimeType"), "size": m.get("size"), "createdAt": m.get("createdAt"),
                           "url": f"/api/admin/exams/{room_key}/media/{m.get('id')}"})
    return {
        "room": room, "mentor": mentor, "questions": [classic_question(q, room_key) for q in questions],
        "frozenAnswers": {qid: frozen_text(v) for qid, v in (paper.get("frozenAnswers") or {}).items()},
        "participants": [participant_row(p, titles) for p in detail.get("participants") or []],
        "participantPage": {"page": page, "pageSize": size, "total": total, "pages": max(1, -(-total // size))},
        "datasets": datasets, "media": media_rows, "jobs": [job_row(j) for j in jobs],
        "telemetry": exam_telemetry(detail.get("totals") or {}),
    }


# Shapers: meetings -----------------------------------------------------------------------
def meeting_row(summary: dict[str, Any], detail: dict[str, Any] | None, owner: dict[str, Any]) -> dict[str, Any]:
    people = (detail or {}).get("participants") or []
    host = next((p.get("name") for p in people if p.get("isHost")), "") or owner.get("name") or ""
    return {"id": summary.get("roomId"), "title": summary.get("title") or "CodeLeaf Meeting", "hostName": host,
            "ownerAccountId": summary.get("ownerAccountId") or "", "owner": owner,
            "isOpen": bool(summary.get("isOpen")),
            "createdAt": summary.get("createdAt"), "activeAt": summary.get("activeAt"),
            "endedAt": summary.get("endedAt") or "",
            "participantCount": summary.get("participantCount", 0),
            "participants": [{k: v for k, v in p.items()} for p in people]}


def meeting_detail(detail: dict[str, Any], owner: dict[str, Any],
                   accounts: dict[str, dict[str, Any]]) -> dict[str, Any]:
    room = {k: v for k, v in detail.items() if k not in {"participants", "events", "title"}}
    room = {"_id": detail.get("roomId"), **room, "roomTitle": detail.get("title")}
    participants = [{**p, "account": accounts.get(str(p.get("accountId") or ""), {})}
                    for p in detail.get("participants") or []]
    events = [{"at": e.get("createdAt"), "id": e.get("id"), "payload": e.get("payload"), "peerId": e.get("peerId"),
               "senderName": e.get("senderName"), "type": e.get("kind")}
              for e in reversed(detail.get("events") or [])]
    return {"room": room, "owner": owner, "participants": participants, "events": events}


# The router ------------------------------------------------------------------------------
class Console:
    """v1 admin calls for one classic request: forwards the console's CSRF header and caches
    account lookups (mentor and owner names) for the request."""

    def __init__(self, request: Request) -> None:
        self.request = request
        self.gateway = V1Gateway(request)
        token = request.headers.get(CSRF_HEADER)
        self._headers = {CSRF_HEADER: token} if token else None
        self._accounts: dict[str, asyncio.Task[dict[str, Any]]] = {}

    async def call(self, method: str, path: str, **kwargs: Any) -> V1Reply:
        return await self.gateway.call(method, f"/admin{path}", headers=self._headers, **kwargs)

    async def account(self, user_id: str) -> dict[str, Any]:
        """``{"name", "email"}`` of an account ({} when unknown)."""
        if not user_id:
            return {}
        if user_id not in self._accounts:
            async def lookup() -> dict[str, Any]:
                reply = await self.call("GET", f"/users/{quote(user_id, safe='')}")
                user = _body(reply).get("user") or {} if reply.ok else {}
                return {"name": user.get("name"), "email": user.get("email")} if user else {}
            self._accounts[user_id] = asyncio.ensure_future(lookup())
        return await self._accounts[user_id]

    async def accounts(self, user_ids: list[str]) -> dict[str, dict[str, Any]]:
        ids = list(dict.fromkeys(i for i in user_ids if i))
        found = await asyncio.gather(*(self.account(i) for i in ids))
        return dict(zip(ids, found, strict=True))


def _q(value: str) -> str:
    return quote(str(value), safe="")


async def _gather(*calls: Awaitable[V1Reply]) -> list[V1Reply]:
    return list(await asyncio.gather(*calls))


def build_router() -> APIRouter:
    router = APIRouter(prefix="/api/admin", tags=["classic"])
    _add_auth_routes(router)
    _add_overview_routes(router)
    _add_user_routes(router)
    _add_exam_routes(router)
    _add_meeting_routes(router)
    _add_queue_routes(router)
    _add_system_routes(router)
    return router


def _add_auth_routes(router: APIRouter) -> None:
    @router.post("/auth/login")
    async def login(request: Request) -> Response:
        try:
            body = await request.json()
        except ValueError:
            body = {}
        body = body if isinstance(body, dict) else {}
        credentials = {"email": str(body.get("email") or "").strip().lower(),
                       "password": str(body.get("password") or "")}
        reply = await Console(request).call("POST", "/auth/sessions", json_body=credentials)
        if not reply.ok:
            return login_error(reply)
        return relay_admin_cookies(reply, ClassicJSONResponse(session_view(_body(reply))))

    @router.get("/auth/me")
    async def me(request: Request) -> Response:
        reply = await Console(request).call("GET", "/auth/session")
        return ClassicJSONResponse(session_view(_body(reply))) if reply.ok else admin_error(reply)

    @router.post("/auth/logout")
    async def logout(request: Request) -> Response:
        reply = await Console(request).call("DELETE", "/auth/sessions/current")
        if not reply.ok:
            return admin_error(reply)
        return relay_admin_cookies(reply, ClassicJSONResponse({"authenticated": False}))


def _add_overview_routes(router: APIRouter) -> None:
    @router.get("/live")
    async def live(request: Request) -> Response:
        console = Console(request)
        window = _int_arg(request.query_params.get("window"), 15, 5, 240)
        overview, settings = await _gather(console.call("GET", "/overview", params={"window": window * 60}),
                                           console.call("GET", "/queue/settings"))
        if not overview.ok:
            return admin_error(overview)
        return classic_json(live_view(_body(overview), _body(settings) if settings.ok else None))


def _add_user_routes(router: APIRouter) -> None:
    @router.get("/users")
    async def users(request: Request) -> Response:
        args = request.query_params
        limit = _int_arg(args.get("limit"), 50, 1, 500)
        params = {"q": str(args.get("q") or "").strip()[:80], "status": str(args.get("status") or "").strip(),
                  "cursor": args.get("cursor"), "limit": limit}
        reply = await Console(request).call("GET", "/users", params=params)
        if not reply.ok:
            if reply.status in (400, 422) and args.get("cursor"):
                return ClassicJSONResponse({"error": "Invalid pagination cursor"}, 400)
            return admin_error(reply)
        return classic_json(user_page(_body(reply), limit))

    @router.get("/users/{user_id}")
    async def user(user_id: str, request: Request) -> Response:
        reply = await Console(request).call("GET", f"/users/{_q(user_id)}")
        if not reply.ok:
            return admin_error(reply, not_found="User not found")
        return classic_json(user_detail(_body(reply), user_id))

    @router.post("/users/{user_id}/sign-out")
    async def sign_out_user(user_id: str, request: Request) -> Response:
        reply = await Console(request).call("POST", f"/users/{_q(user_id)}/sessions/revoke")
        if not reply.ok:
            return admin_error(reply, not_found="User not found")
        return classic_json({"signedOut": True, "sessions": _body(reply).get("revoked", 0)})

    @router.post("/users/{user_id}/status")
    async def set_status(user_id: str, request: Request) -> Response:
        try:
            body = await request.json()
        except ValueError:
            body = {}
        status = str((body if isinstance(body, dict) else {}).get("status") or "")
        console = Console(request)
        if status not in {"active", "suspended"}:
            # Authenticate first, as the classic decorator did, then reject the value.
            check = await console.call("GET", "/auth/session")
            if not check.ok:
                return admin_error(check)
            return ClassicJSONResponse({"error": "status must be active or suspended"}, 400)
        reply = await console.call("PUT", f"/users/{_q(user_id)}/status", json_body={"status": status})
        if not reply.ok:
            return admin_error(reply, not_found="User not found")
        return classic_json({"userId": user_id, "status": status})

    @router.delete("/users/{user_id}")
    async def delete_user(user_id: str, request: Request) -> Response:
        reply = await Console(request).call("DELETE", f"/users/{_q(user_id)}")
        if not reply.ok:
            return admin_error(reply, not_found="User not found")
        return classic_json({"deleted": True, "userId": user_id})


def _exam_status(raw: str) -> str:
    raw = str(raw or "").strip()
    return {"active": "live,waiting"}.get(raw, raw)


def _add_exam_routes(router: APIRouter) -> None:
    @router.get("/exams")
    async def exams(request: Request) -> Response:
        args = request.query_params
        console = Console(request)
        limit = _int_arg(args.get("limit"), 50, 1, 200)
        reply = await console.call("GET", "/exams", params={"status": _exam_status(args.get("status", "")),
                                                            "limit": limit, **page_params(args.get("before"))})
        if not reply.ok:
            return admin_error(reply)
        rows = _items(reply)
        mentors = await console.accounts([str(r.get("mentorId") or "") for r in rows])
        items = [exam_row(r, mentors.get(str(r.get("mentorId") or ""), {})) for r in rows]
        cursor = _body(reply).get("nextCursor")
        return classic_json({"items": items, "meta": {"count": len(items), "hasMore": bool(cursor),
                                                      "nextBefore": cursor, "asOf": _now_iso()}})

    @router.get("/exams/{room_id}")
    async def exam(room_id: str, request: Request) -> Response:
        args = request.query_params
        console = Console(request)
        room = _q(room_id.strip().upper())
        page = _int_arg(args.get("page"), 1, 1, 1_000_000)
        size = _int_arg(args.get("limit"), 25, 1, 100)
        detail, paper, media, jobs = await _gather(
            console.call("GET", f"/exams/{room}", params={"page": page, "limit": size,
                                                          "q": str(args.get("q") or "").strip()[:80]}),
            console.call("GET", f"/exams/{room}/paper"),
            console.call("GET", f"/exams/{room}/media"),
            console.call("GET", f"/exams/{room}/jobs", params={"limit": 100}))
        if not detail.ok:
            return admin_error(detail, not_found="Exam room not found")
        body = _body(detail)
        mentor = await console.account(str((body.get("exam") or {}).get("mentorId") or ""))
        return classic_json(exam_detail(room_id.strip().upper(), body, _body(paper) if paper.ok else {},
                                        _items(media), _items(jobs), mentor))

    @router.get("/exams/{room_id}/media/{media_id}")
    async def exam_media(room_id: str, media_id: str, request: Request) -> Response:
        console = Console(request)
        listing = await console.call("GET", f"/exams/{_q(room_id.strip().upper())}/media")
        if not listing.ok and listing.error.get("code") in ADMIN_MESSAGES:
            return admin_error(listing)
        if not any(m.get("id") == media_id for m in _items(listing)):
            return ClassicJSONResponse({"error": "Media not found"}, 404)
        status, headers, chunks = await console.gateway.stream("GET", f"/admin/media/{_q(media_id)}")
        if status != 200:
            async for _ in chunks:
                pass
            return ClassicJSONResponse({"error": "Media not found"}, 404)
        keep = {name: headers[name] for name in ("content-length", "content-disposition", "etag",
                                                 "x-content-type-options", "content-security-policy")
                if name in headers}
        keep["Cache-Control"] = "private, max-age=300"
        return StreamingResponse(chunks, media_type=headers.get("content-type", "application/octet-stream"),
                                 headers=keep)

    @router.post("/exams/{room_id}/complete")
    async def complete_exam(room_id: str, request: Request) -> Response:
        room = room_id.strip().upper()
        reply = await Console(request).call("POST", f"/exams/{_q(room)}/end")
        if not reply.ok:
            return admin_error(reply, not_found="Exam room not found")
        return classic_json({"completed": True, "roomId": room})

    @router.delete("/exams/{room_id}")
    async def delete_exam(room_id: str, request: Request) -> Response:
        room = room_id.strip().upper()
        reply = await Console(request).call("DELETE", f"/exams/{_q(room)}")
        if not reply.ok:
            return admin_error(reply, not_found="Exam room not found")
        return classic_json({"deleted": True, "roomId": room})


def _add_meeting_routes(router: APIRouter) -> None:
    @router.get("/meetings")
    async def meetings(request: Request) -> Response:
        args = request.query_params
        console = Console(request)
        status = str(args.get("status") or "")
        params = {"status": status if status in {"open", "closed"} else "",
                  "limit": _int_arg(args.get("limit"), 50, 1, 200), **page_params(args.get("before"))}
        reply = await console.call("GET", "/meetings", params=params)
        if not reply.ok:
            return admin_error(reply)
        rows = _items(reply)
        occupied = [r for r in rows if r.get("participantCount")]
        details = await _gather(*(console.call("GET", f"/meetings/{_q(r.get('roomId'))}") for r in occupied))
        by_room = {r.get("roomId"): _body(d) for r, d in zip(occupied, details, strict=True) if d.ok}
        owners = await console.accounts([str(r.get("ownerAccountId") or "") for r in rows])
        items = [meeting_row(r, by_room.get(r.get("roomId")), owners.get(str(r.get("ownerAccountId") or ""), {}))
                 for r in rows]
        cursor = _body(reply).get("nextCursor")
        return classic_json({"items": items, "meta": {"count": len(items), "hasMore": bool(cursor),
                                                      "nextBefore": cursor, "asOf": _now_iso()}})

    @router.get("/meetings/{room_id}")
    async def meeting(room_id: str, request: Request) -> Response:
        console = Console(request)
        reply = await console.call("GET", f"/meetings/{_q(room_id.strip().upper())}")
        if not reply.ok:
            return admin_error(reply, not_found="Meeting room not found")
        body = _body(reply)
        owner_id = str(body.get("ownerAccountId") or "")
        accounts = await console.accounts([owner_id, *(str(p.get("accountId") or "")
                                                       for p in body.get("participants") or [])])
        return classic_json(meeting_detail(body, accounts.get(owner_id, {}), accounts))

    async def change(room_id: str, request: Request, method: str, path: str, answer: str) -> Response:
        room = room_id.strip().upper()
        reply = await Console(request).call(method, f"/meetings/{_q(room)}{path}")
        if not reply.ok:
            return admin_error(reply, not_found="Meeting room not found")
        return classic_json({answer: True, "roomId": room})

    @router.post("/meetings/{room_id}/complete")
    async def complete_meeting(room_id: str, request: Request) -> Response:
        return await change(room_id, request, "POST", "/close", "completed")

    @router.delete("/meetings/{room_id}")
    async def delete_meeting(room_id: str, request: Request) -> Response:
        return await change(room_id, request, "DELETE", "", "deleted")


def _add_queue_routes(router: APIRouter) -> None:
    @router.get("/queue")
    async def queue(request: Request) -> Response:
        args = request.query_params
        console = Console(request)
        window = _int_arg(args.get("window"), 60, 5, 1440)
        params = {"state": str(args.get("status") or ""), "limit": _int_arg(args.get("limit"), 50, 1, 200),
                  **page_params(args.get("before"))}
        jobs, stats, settings = await _gather(console.call("GET", "/jobs", params=params),
                                              console.call("GET", "/jobs/stats", params={"window": window * 60}),
                                              console.call("GET", "/queue/settings"))
        failed = _first_failure(jobs, stats, settings) or next((r for r in (jobs, stats, settings) if not r.ok), None)
        if failed is not None:
            return admin_error(failed)
        stats_body = _body(stats)
        cursor = _body(jobs).get("nextCursor")
        return classic_json({"stats": queue_stats(stats_body, _body(settings)),
                             "jobs": [job_row(j) for j in _items(jobs)],
                             "hasMore": bool(cursor), "nextBefore": cursor, "enabled": stats_body.get("enabled"),
                             "handlers": sorted(stats_body.get("kinds") or []), "asOf": _now_iso()})

    @router.get("/jobs/{job_id}")
    async def job(job_id: str, request: Request) -> Response:
        reply = await Console(request).call("GET", f"/jobs/{_q(job_id)}")
        if not reply.ok:
            return admin_error(reply, not_found="Job not found")
        body = _body(reply)
        return classic_json({"job": job_row(body), "result": body.get("result")})

    @router.post("/jobs/{job_id}/retry")
    async def retry(job_id: str, request: Request) -> Response:
        reply = await Console(request).call("POST", f"/jobs/{_q(job_id)}/retry")
        if not reply.ok:
            if reply.status in (404, 409):
                return ClassicJSONResponse({"error": "Only failed or superseded jobs can be retried"}, 400)
            return admin_error(reply)
        return classic_json({"retried": True})

    @router.get("/queue/settings")
    async def queue_settings(request: Request) -> Response:
        reply = await Console(request).call("GET", "/queue/settings")
        if not reply.ok:
            return admin_error(reply)
        body = _body(reply)
        return classic_json({"settings": queue_settings_view(body), "limits": queue_limits(body)})

    @router.post("/queue/settings")
    async def update_queue_settings(request: Request) -> Response:
        try:
            body = await request.json()
        except ValueError:
            body = {}
        console = Console(request)
        changes, problem = check_queue_settings(body if isinstance(body, dict) else {})
        if problem:
            check = await console.call("GET", "/auth/session")
            return admin_error(check) if not check.ok else ClassicJSONResponse({"error": problem}, 400)
        reply = await console.call("PATCH", "/queue/settings", json_body=changes)
        if not reply.ok:
            return admin_error(reply)
        return classic_json({"settings": queue_settings_view(_body(reply))})

    @router.post("/queue/drain")
    async def drain(request: Request) -> Response:
        reply = await Console(request).call("POST", "/queue/drain")
        if not reply.ok:
            return admin_error(reply)
        return classic_json({"ran": _body(reply).get("ran", 0)})

    @router.get("/rate-limits")
    async def rate_limits(request: Request) -> Response:
        reply = await Console(request).call("GET", "/rate-limits")
        return classic_json(rate_limit_view(_body(reply))) if reply.ok else admin_error(reply)

    @router.post("/rate-limits")
    async def update_rate_limits(request: Request) -> Response:
        try:
            body = await request.json()
        except ValueError:
            body = {}
        console = Console(request)
        current = await console.call("GET", "/rate-limits")
        if not current.ok:
            return admin_error(current)
        patch, problem = check_rate_limits(body if isinstance(body, dict) else {})
        if problem:
            return ClassicJSONResponse({"error": problem}, 400)
        if not patch:
            patch = {"enabled": _body(current).get("enabled")}
        reply = await console.call("PATCH", "/rate-limits", json_body=fill_rules(patch, _body(current)))
        if not reply.ok:
            return admin_error(reply)
        return classic_json(rate_limit_snapshot(_body(reply)))


def _failure_hours(raw: Any) -> int:
    hours = _int_arg(raw, 24, 1, 168)
    return next(h for h in FAILURE_HOURS if h >= hours)


def _add_system_routes(router: APIRouter) -> None:
    @router.get("/requests")
    async def requests(request: Request) -> Response:
        args = request.query_params
        console = Console(request)
        window = _int_arg(args.get("window"), 60, 5, 1440)
        hours = _failure_hours(args.get("hours"))
        summary, failures = await _gather(
            console.call("GET", "/requests/summary", params={"window": window * 60}),
            console.call("GET", "/requests/failures", params={"hours": hours}))
        failed = _first_failure(summary, failures) or next((r for r in (summary, failures) if not r.ok), None)
        if failed is not None:
            return admin_error(failed)
        since = _moment(_body(failures).get("since")) or datetime.now(UTC) - timedelta(hours=hours)
        log = await failed_requests(console, args, since)
        if isinstance(log, V1Reply):
            return admin_error(log)
        known = failure_accounts(_body(failures))
        missing = [u for u in dict.fromkeys(subject_parts(r.get("subject", ""))[0] for r in log["items"])
                   if u and u not in known]
        report = failure_report(_body(failures), log, "", await console.accounts(missing))
        return classic_json({"summary": request_summary(_body(summary)), "failures": report, "asOf": _now_iso()})

    async def failed_requests(console: Console, args: Any, since: datetime) -> dict[str, Any] | V1Reply:
        """A full page of failed requests matching the classic filters (window, 4xx/5xx, user, path
        contains). Path matching is on the classic path, so v1 pages are scanned until the page is
        full, the window is passed, or :data:`REQUEST_SCAN_PAGES` pages were read."""
        status, path = str(args.get("status") or ""), str(args.get("path") or "").strip()[:100]
        user_id = str(args.get("userId") or "").strip()
        limit = _int_arg(args.get("limit"), 100, 1, 500)
        filtering = bool(path) or status == "4xx"
        params: dict[str, Any] = {"limit": 500 if filtering else limit + 1,
                                  "minStatus": 500 if status == "5xx" else 400,
                                  "subject": f"user:{user_id}" if user_id else "", **page_params(args.get("before"))}
        matched: list[dict[str, Any]] = []
        for _ in range(REQUEST_SCAN_PAGES):
            reply = await console.call("GET", "/requests", params=params)
            if not reply.ok:
                return reply
            rows = _items(reply)
            for row in rows:
                if wanted_row(request_row(row), status_filter=status, path=path, since=since):
                    matched.append(row)
            older = rows and (_moment(rows[-1].get("at")) or since) < since
            cursor = _body(reply).get("nextCursor")
            if len(matched) > limit or older or not cursor:
                break
            params = {**{k: v for k, v in params.items() if k not in {"before", "cursor"}}, "cursor": cursor}
        else:
            # Scan budget spent before the page filled: continue after the last row read.
            return {"items": matched, "nextCursor": cursor}
        more = len(matched) > limit
        return {"items": matched[:limit], "nextCursor": row_cursor(matched[limit - 1]) if more else None}

    @router.get("/services")
    async def services(request: Request) -> Response:
        reply = await Console(request).call("GET", "/services")
        return classic_json(services_view(_body(reply))) if reply.ok else admin_error(reply)

    @router.get("/audit")
    async def audit(request: Request) -> Response:
        reply = await Console(request).call("GET", "/audit", params={"limit": 300})
        if not reply.ok:
            return admin_error(reply)
        body = _body(reply)
        return classic_json({"admin": [audit_row(e) for e in body.get("admin") or []], "auth": body.get("auth") or []})

    @router.get("/settings")
    async def settings(request: Request) -> Response:
        console = Console(request)
        session, queue = await _gather(console.call("GET", "/auth/session"), console.call("GET", "/queue/settings"))
        if not session.ok:
            return admin_error(session)
        return classic_json({"settings": {
            "environment": os.getenv("APP_ENV", "production"),
            "authRequired": os.getenv("AUTH_REQUIRED", "0").lower() in {"1", "true", "yes"},
            "queue": queue_settings_view(_body(queue)) if queue.ok else {},
            "requestMetrics": os.getenv("REQUEST_METRICS", "1"),
            "adminRole": (_body(session).get("admin") or {}).get("role", "unknown"),
        }})


#: Collections that hold what the old app kept in its Redis-compatible keyspaces.
KEYSPACES = (("exams", "room:*"), ("participants", "room members / leaderboards"),
             ("idempotency_keys", "idempotency_keys"), ("rate_buckets", "rate_limits"), ("rate_limits", "rate_limits"),
             ("cache", "cache"), ("grading_locks", "grading_locks"), ("kv", "kv"))
REDIS_MODE = "MongoDB-backed Redis-compatible layer (MongoDB collections stand in for Redis keyspaces)"


def redis_keyspaces(databases: list[dict[str, Any]]) -> list[dict[str, Any]]:
    found = {c.get("name"): c for db in databases for c in db.get("collectionStats") or []}
    return [{"name": label, "collection": name, "keys": found[name].get("count")}
            for name, label in KEYSPACES if name in found]


def services_view(body: dict[str, Any]) -> dict[str, Any]:
    database = body.get("database") or {}
    status = database.get("status")
    databases = database.get("databases") or []
    mongo = {"status": "healthy" if status in {"healthy", "ok", "up", "memory"} else (status or "unknown"),
             "pingMs": database.get("pingMs"), "databases": databases,
             "server": database.get("server") or {}, "pool": database.get("pool") or {}}
    if status not in {"healthy", "ok", "up", "memory"} and database.get("detail"):
        mongo["detail"] = database["detail"]
    if database.get("serverStatus"):
        mongo["serverStatus"] = database["serverStatus"]
    cache = dict(body.get("cache") or {})
    cache.pop("caches", None)
    return {
        "mongo": mongo,
        "redis": {"mode": REDIS_MODE, "realRedisConfigured": any(
            i.get("configured") for i in body.get("integrations") or [] if "Redis" in str(i.get("name"))),
            "keyspaces": redis_keyspaces(databases)},
        "cache": cache,
        "vercel": body.get("deployment") or {},
        "integrations": body.get("integrations") or [],
        "runtimes": body.get("runtimes") or {},
        "checkedAt": body.get("checkedAt"),
    }
