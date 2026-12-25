"""Classic accounts, visitor analytics and the editor AI assistant.

| classic route                       | v1 route(s)                                          |
|-------------------------------------|------------------------------------------------------|
| GET    /api/auth/me                 | GET /auth/session                                    |
| GET    /api/auth/colleges           | GET /colleges                                        |
| POST   /api/auth/register           | POST /auth/signup                                    |
| POST   /api/auth/verify-email       | POST /auth/signup/verify      (sets the session)     |
| POST   /api/auth/resend-verification| POST /auth/signup/resend                             |
| POST   /api/auth/login              | POST /auth/sessions           (sets the session)     |
| POST   /api/auth/logout             | DELETE /auth/sessions/current (clears the session)   |
| POST   /api/auth/forgot-password    | POST /auth/password/forgot                           |
| POST   /api/auth/reset-password     | POST /auth/password/reset                            |
| POST   /api/auth/change-password    | PUT /auth/password                                   |
| GET    /api/auth/profile            | GET /users/me                                        |
| PUT    /api/auth/profile            | PATCH /users/me                                      |
| DELETE /api/auth/account            | DELETE /users/me              (clears the session)   |
| GET    /api/auth/search             | GET /users?q=  (cursor pages walked for offset)      |
| GET    /api/auth/profile/{user_id}  | GET /users/{user_id}                                 |
| GET    /api/analytics               | POST /analytics/heartbeats + GET /analytics/summary  |
| POST   /api/analytics/launch        | POST /analytics/launches                             |
| POST   /api/analytics/heartbeat     | POST /analytics/heartbeats                           |
| POST   /api/ai/editor-assist        | POST /assistant/reviews                              |
| GET    /reset-password?token=       | (redirect) to /?reset= which the classic UI opens    |

Session cookies set or cleared by v1 are relayed, so the browser stays signed in.
Errors keep the classic flat shape the old UI reads (``data.error``).
"""

from __future__ import annotations

import os
import uuid
from datetime import datetime
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, RedirectResponse

from codeleaf.services.classic_api.gateway import ClassicJSONResponse, V1Gateway, V1Reply, classic_json, relay_cookies

AUTH_REQUIRED_BODY = {"error": "Authentication required", "code": "AUTH_REQUIRED"}
RATE_LIMITED_MESSAGE = "Too many authentication attempts. Try again shortly."
FORGOT_MESSAGE = "If an account exists for that email, a reset link has been sent."
NO_AI_MESSAGE = "No AI provider is configured. Set GEMINI_API_KEY or GROQ_API_KEY on the server."
AI_TOO_LARGE_MESSAGE = "This file is too large for one AI context window."
SEARCH_PAGE_LIMIT = 50


def auth_required_flag() -> bool:
    return os.getenv("AUTH_REQUIRED", "0").strip().lower() in {"1", "true", "yes"}


# Shaping ----------------------------------------------------------------------------------
def classic_user(user: dict[str, Any] | None) -> dict[str, Any] | None:
    """The v1 account in the classic ``_safe_user`` shape."""
    if not user:
        return None
    prefs = user.get("preferences") or {}
    return {
        "id": user.get("id", ""), "email": user.get("email", ""), "name": user.get("name", ""),
        "avatar": user.get("avatar", ""), "cover": user.get("cover", ""), "college": user.get("college", ""),
        "linkedin": "", "bio": user.get("bio", ""), "phone": user.get("phone", ""),
        "links": user.get("links", []),
        "preferences": {"emailNotifications": bool(prefs.get("emailNotifications", True)),
                        "assessmentReminders": bool(prefs.get("assessmentReminders", True)),
                        "profileVisibility": prefs.get("profileVisibility", "members")},
        "providers": ["password"],
        "emailVerified": bool(user.get("emailVerified", False)),
        "createdAt": user.get("createdAt"),
    }


def public_user(user: dict[str, Any]) -> dict[str, Any]:
    return {key: user.get(key, [] if key == "links" else "") for key in ("id", "name", "avatar", "college", "bio",
                                                                          "links")}


def public_profile(profile: dict[str, Any]) -> dict[str, Any]:
    # v1 only reveals the email on your own profile; other members get "".
    return {**public_user(profile), "email": profile.get("email") or "", "emailVerified": True,
            "createdAt": profile.get("createdAt")}


def analytics_stats(summary: dict[str, Any], client_id: str | None) -> dict[str, Any]:
    return {"total_visits": summary.get("uniqueVisitors", 0), "active_users": summary.get("activeUsers", 1),
            "total_profile_visits": summary.get("schemaViews", 0), "queries_executed": summary.get("queries", 0),
            "collection_visits": summary.get("collectionViews", {}), "client_id": client_id,
            "first_visited": None, "last_visited": None}


def launch_result(summary: dict[str, Any]) -> dict[str, Any]:
    return {"total_visits": summary.get("uniqueVisitors", 0), "active_users": max(1, summary.get("activeUsers", 1)),
            "last_visited": datetime.now().isoformat(timespec="seconds")}


def note_text(note: Any) -> str:
    if isinstance(note, dict):
        return f"Line {note['line']}: {note.get('note', '')}" if note.get("line") else str(note.get("note", ""))
    return str(note)


def review_result(body: dict[str, Any]) -> dict[str, Any]:
    return {"status": "ok", "provider": body.get("provider", ""), "summary": body.get("summary", ""),
            "suggestion": body.get("suggestion", ""), "corrected_code": body.get("correctedCode", ""),
            "line_notes": [note_text(n) for n in body.get("lineNotes", [])]}


def profile_changes(body: dict[str, Any]) -> dict[str, Any]:
    """The classic profile update, cleaned the way the old service did, as a v1 patch."""
    changes: dict[str, Any] = {key: _text(body.get(key)) for key in ("name", "avatar", "cover", "college", "phone",
                                                                      "bio") if key in body}
    if "links" in body:
        links = body["links"] if isinstance(body["links"], list) else []
        changes["links"] = [{"label": _text(item.get("label")).strip()[:40] or "Website",
                             "url": _text(item.get("url"))[:300]}
                            for item in links[:20]
                            if isinstance(item, dict) and _text(item.get("url")).startswith(("https://", "http://"))]
    if isinstance(body.get("preferences"), dict):
        prefs = body["preferences"]
        changes["preferences"] = {
            "emailNotifications": bool(prefs.get("emailNotifications", True)),
            "assessmentReminders": bool(prefs.get("assessmentReminders", True)),
            "profileVisibility": "public" if prefs.get("profileVisibility") == "public" else "members"}
    return changes


def _text(value: Any) -> str:
    return "" if value is None else str(value)


# Errors -------------------------------------------------------------------------------------
#: v1 messages reworded the way the classic handler of a route phrased them.
CLASSIC_MESSAGES: dict[str, dict[str, str]] = {
    "resend": {"No pending verification was found. Please sign up again.":
               "No pending verification was found. Please create the account again."},
    "profile": {"Name must be between 2 and 100 characters.": "Name must contain at least 2 characters."},
    "change-password": {"Password must contain at least 10 characters.":
                        "New password must contain at least 10 characters."},
}


def auth_error(reply: V1Reply, client_status: int = 400, route: str = "") -> JSONResponse:
    """A v1 failure as the classic auth handlers answered it.

    Validation-type failures (the old ``ValueError``) become ``client_status``; sign-in
    required, rate limits and outages keep their own classic status and body.
    """
    status = reply.status
    message = reply.error.get("message") or "Request failed"
    message = CLASSIC_MESSAGES.get(route, {}).get(message, message)
    if status == 401 and client_status != 401:
        body, status = dict(AUTH_REQUIRED_BODY), 401
    elif status == 429:
        body = {"error": RATE_LIMITED_MESSAGE, "code": "AUTH_RATE_LIMITED"}
    elif status >= 500:
        body = {"error": message}
        status = 503
    else:
        body, status = {"error": message}, client_status
    response = ClassicJSONResponse(body, status_code=status)
    retry_after = reply.headers.get("retry-after")
    if retry_after and status == 429:
        response.headers["Retry-After"] = retry_after
    return relay_cookies(reply, response)


def ai_error(reply: V1Reply) -> JSONResponse:
    error = reply.error
    message = error.get("message") or "AI assistance failed. Please try again."
    if error.get("code") == "AI_NOT_CONFIGURED":
        message = NO_AI_MESSAGE
    elif reply.status == 413:
        message = AI_TOO_LARGE_MESSAGE
    elif reply.status == 401:
        message = "Authentication required"
    elif reply.status == 503 and not message.startswith("All configured"):
        message = f"AI assistance is temporarily unavailable: {message}"
    status = 400 if reply.status == 422 else reply.status
    response = ClassicJSONResponse({"status": "error", "error": message}, status_code=status)
    if reply.headers.get("retry-after"):
        response.headers["Retry-After"] = reply.headers["retry-after"]
    return response


async def _json(request: Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001 - Flask's get_json(silent=True)
        return {}
    return body if isinstance(body, dict) else {}


# Routes --------------------------------------------------------------------------------------
def build_router() -> APIRouter:
    outer = APIRouter(tags=["classic"])

    @outer.get("/reset-password", include_in_schema=False)
    async def reset_link(token: str = "") -> RedirectResponse:
        # v1 emails link to /reset-password?token=...; the classic UI opens its reset form on /?reset=...
        return RedirectResponse(f"/?reset={quote(token, safe='')}" if token else "/", status_code=302)

    router = APIRouter(prefix="/api")
    _session_routes(router)
    _password_routes(router)
    _profile_routes(router)
    _analytics_routes(router)
    _assistant_routes(router)
    outer.include_router(router)
    return outer


def _session_routes(router: APIRouter) -> None:
    @router.get("/auth/me")
    async def me(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", "/auth/session")
        user = classic_user(reply.body.get("user")) if reply.ok and isinstance(reply.body, dict) else None
        response = classic_json({"authenticated": bool(user), "required": auth_required_flag(), "user": user},
                                reply=reply)
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        return response

    @router.get("/auth/colleges")
    async def colleges(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", "/colleges")
        if not reply.ok:
            return auth_error(reply)
        return classic_json({"colleges": reply.body.get("items", []),
                             "otherValue": reply.body.get("otherValue", "__other__")})

    @router.post("/auth/register")
    async def register(request: Request) -> JSONResponse:
        body = await _json(request)
        payload = {key: _text(body.get(key)) for key in ("name", "email", "password", "college")}
        reply = await V1Gateway(request).call("POST", "/auth/signup", json_body=payload)
        if not reply.ok:
            return auth_error(reply)
        return classic_json({"authenticated": False, "verificationRequired": True, "email": reply.body.get("email")},
                            201, reply=reply)

    @router.post("/auth/verify-email")
    async def verify(request: Request) -> JSONResponse:
        body = await _json(request)
        reply = await V1Gateway(request).call("POST", "/auth/signup/verify",
                                              json_body={"email": _text(body.get("email")),
                                                         "code": _text(body.get("code"))[:16]})
        if not reply.ok:
            return auth_error(reply)
        return classic_json({"authenticated": True, "user": classic_user(reply.body.get("user"))}, reply=reply)

    @router.post("/auth/resend-verification")
    async def resend(request: Request) -> JSONResponse:
        body = await _json(request)
        reply = await V1Gateway(request).call("POST", "/auth/signup/resend",
                                              json_body={"email": _text(body.get("email"))})
        return auth_error(reply, route="resend") if not reply.ok else classic_json({"sent": True}, reply=reply)

    @router.post("/auth/login")
    async def login(request: Request) -> JSONResponse:
        body = await _json(request)
        reply = await V1Gateway(request).call("POST", "/auth/sessions",
                                              json_body={"email": _text(body.get("email")),
                                                         "password": _text(body.get("password"))})
        if not reply.ok:
            return auth_error(reply, 401)
        return classic_json({"authenticated": True, "user": classic_user(reply.body.get("user"))}, reply=reply)

    @router.post("/auth/logout")
    async def logout(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("DELETE", "/auth/sessions/current")
        return classic_json({"authenticated": False}, reply=reply)


def _password_routes(router: APIRouter) -> None:
    @router.post("/auth/forgot-password")
    async def forgot(request: Request) -> JSONResponse:
        body = await _json(request)
        reply = await V1Gateway(request).call("POST", "/auth/password/forgot",
                                              json_body={"email": _text(body.get("email"))})
        if reply.status == 429 or reply.status >= 500:
            return auth_error(reply)
        # The old handler never revealed whether the address was valid or known.
        return classic_json({"sent": True, "message": FORGOT_MESSAGE})

    @router.post("/auth/reset-password")
    async def reset(request: Request) -> JSONResponse:
        body = await _json(request)
        reply = await V1Gateway(request).call("POST", "/auth/password/reset",
                                              json_body={"token": _text(body.get("token"))[:200],
                                                         "newPassword": _text(body.get("newPassword"))})
        return auth_error(reply) if not reply.ok else classic_json({"reset": True}, reply=reply)

    @router.post("/auth/change-password")
    async def change(request: Request) -> JSONResponse:
        body = await _json(request)
        reply = await V1Gateway(request).call("PUT", "/auth/password",
                                              json_body={"currentPassword": _text(body.get("currentPassword")),
                                                         "newPassword": _text(body.get("newPassword"))})
        if not reply.ok:
            return auth_error(reply, route="change-password")
        return classic_json({"changed": True}, reply=reply)


def _profile_routes(router: APIRouter) -> None:
    @router.get("/auth/profile")
    async def profile(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", "/users/me")
        return auth_error(reply) if not reply.ok else classic_json({"user": classic_user(reply.body)})

    @router.put("/auth/profile")
    async def update_profile(request: Request) -> JSONResponse:
        gateway = V1Gateway(request)
        changes = profile_changes(await _json(request))
        reply = await gateway.call("PATCH", "/users/me", json_body=changes)
        return auth_error(reply, route="profile") if not reply.ok else classic_json({"user": classic_user(reply.body)})

    @router.delete("/auth/account")
    async def delete_account(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("DELETE", "/users/me")
        if not reply.ok:
            return auth_error(reply, 404)
        return classic_json({"deleted": True, "authenticated": False}, reply=reply)

    @router.get("/auth/search")
    async def search(request: Request) -> JSONResponse:
        gateway = V1Gateway(request)
        query = (request.query_params.get("q") or "").strip()[:80]
        if not query:
            # The old handler checked sign-in first.
            session = await gateway.call("GET", "/auth/session")
            if not (session.ok and session.body.get("authenticated")):
                return ClassicJSONResponse(AUTH_REQUIRED_BODY, status_code=401)
            return classic_json({"users": []})
        try:
            limit = max(1, min(int(request.query_params.get("limit", 25)), 50))
            offset = max(0, min(int(request.query_params.get("offset", 0)), 1000))
        except (TypeError, ValueError):
            limit, offset = 25, 0
        users: list[dict[str, Any]] = []
        cursor: str | None = None
        while len(users) < offset + limit + 1:
            reply = await gateway.call("GET", "/users", params={"q": query, "limit": SEARCH_PAGE_LIMIT,
                                                                "cursor": cursor})
            if not reply.ok:
                return auth_error(reply)
            users.extend(reply.body.get("items", []))
            cursor = reply.body.get("nextCursor")
            if not cursor:
                break
        window = users[offset:offset + limit + 1]
        has_more = len(window) > limit
        return classic_json({"users": [public_user(u) for u in window[:limit]], "hasMore": has_more,
                             "nextOffset": offset + limit if has_more else None})

    @router.get("/auth/profile/{user_id}")
    async def member_profile(user_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", f"/users/{quote(user_id, safe='')}")
        if reply.status == 401:
            return auth_error(reply)
        if not reply.ok:
            return ClassicJSONResponse({"error": "Profile not found"}, status_code=404)
        return classic_json({"profile": public_profile(reply.body)})


def _analytics_routes(router: APIRouter) -> None:
    @router.get("/analytics")
    async def stats(request: Request) -> JSONResponse:
        gateway = V1Gateway(request)
        client_id = request.query_params.get("client_id")
        if client_id:
            await gateway.call("POST", "/analytics/heartbeats", json_body={"clientId": client_id})
        reply = await gateway.call("GET", "/analytics/summary")
        if not reply.ok:
            return classic_json({"error": reply.error.get("message") or "Analytics unavailable"}, reply.status)
        return classic_json(analytics_stats(reply.body, client_id))

    @router.post("/analytics/launch")
    async def launch(request: Request) -> JSONResponse:
        body = await _json(request)
        client_id = _text(body.get("client_id")) or str(uuid.uuid4())
        reply = await V1Gateway(request).call("POST", "/analytics/launches", json_body={"clientId": client_id})
        if not reply.ok:
            return classic_json({"error": reply.error.get("message") or "Analytics unavailable"}, reply.status)
        return classic_json(launch_result(reply.body))

    @router.post("/analytics/heartbeat")
    async def heartbeat(request: Request) -> JSONResponse:
        body = await _json(request)
        if body.get("client_id"):
            await V1Gateway(request).call("POST", "/analytics/heartbeats",
                                          json_body={"clientId": _text(body["client_id"])})
        return classic_json({"status": "ok"})


def _assistant_routes(router: APIRouter) -> None:
    @router.post("/ai/editor-assist")
    async def editor_assist(request: Request) -> JSONResponse:
        body = await _json(request)
        payload = {"code": _text(body.get("code", "")), "language": _text(body.get("language", "mongodb"))[:40],
                   "filename": _text(body.get("filename", "Untitled"))[:180],
                   "instruction": _text(body.get("request", "Review this code and suggest improvements."))[:2000],
                   "autoFix": bool(body.get("autoFill", False))}
        if not payload["code"].strip():
            return ClassicJSONResponse({"status": "error",
                                        "error": "Open a file or write code before asking CodeLeaf AI."}, 400)
        if len(payload["code"]) > 120000:
            return ClassicJSONResponse({"status": "error", "error": AI_TOO_LARGE_MESSAGE}, 413)
        reply = await V1Gateway(request).call("POST", "/assistant/reviews", json_body=payload)
        return ai_error(reply) if not reply.ok else classic_json(review_result(reply.body))
