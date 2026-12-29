"""Classic routes of the coding assistant.

| classic route              | v1 route                                                         |
|----------------------------|------------------------------------------------------------------|
| POST /api/ai/chat          | POST /assistant/turns (JSON, or NDJSON progress on request)       |
| POST /api/ai/editor-assist | POST /assistant/reviews (the original one-off review)             |

``/ai/chat`` streams ``progress`` lines whose ``stage`` is ``read``, ``queue``, ``model``, ``reply`` (``detail`` is the
next piece of the answer), ``edit``, ``apply`` or ``restart``, then one ``result`` line with ``httpStatus`` and
``data``:
``{"status": "ok", "reply", "code", "applied", "rejected", "truncated", "provider"}`` or
``{"status": "error", "error", "code", "retryAfter"?}``; a refusal by a rate limit also says ``limit``,
``level`` and ``tightened`` (the load is why).
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from codeleaf.services.classic_api.gateway import (
    ClassicJSONResponse,
    V1Gateway,
    V1Reply,
    classic_json,
    classic_stream,
    wants_ndjson,
)
from codeleaf.services.classic_api.routes.exam_shapes import limit_facts

NO_AI_MESSAGE = "No AI provider is configured. Set GEMINI_API_KEY or GROQ_API_KEY on the server."
AI_TOO_LARGE_MESSAGE = "This file is too large for one AI context window."
MAX_CODE_CHARS = 120_000


# Shaping (pure) -----------------------------------------------------------------------
def note_text(note: Any) -> str:
    if isinstance(note, dict):
        return f"Line {note['line']}: {note.get('note', '')}" if note.get("line") else str(note.get("note", ""))
    return str(note)


def review_result(body: dict[str, Any]) -> dict[str, Any]:
    return {"status": "ok", "provider": body.get("provider", ""), "summary": body.get("summary", ""),
            "suggestion": body.get("suggestion", ""), "corrected_code": body.get("correctedCode", ""),
            "line_notes": [note_text(n) for n in body.get("lineNotes", [])]}


def turn_answer(status: int, body: Any) -> tuple[int, dict[str, Any]]:
    """A v1 turn, or its refusal, as (HTTP status, classic body)."""
    if 200 <= status < 300 and isinstance(body, dict):
        return 200, {"status": "ok", **body}
    error = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else {}
    details = error.get("details") if isinstance(error.get("details"), dict) else {}
    answer = {"status": "error", "error": error.get("message") or "The assistant could not answer.",
              "code": error.get("code") or "ERROR"}
    if details.get("retryAfter"):
        answer.update(limit_facts(error) if answer["code"] == "RATE_LIMITED" else {"retryAfter": details["retryAfter"]})
    return status, answer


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


def _text(value: Any) -> str:
    return "" if value is None else str(value)


# Routes -------------------------------------------------------------------------------
def build_router() -> APIRouter:
    router = APIRouter(prefix="/api", tags=["classic"])

    @router.post("/ai/chat")
    async def chat(request: Request) -> Response:
        # The body is the v1 body: message, mode, code, language, filename, selection, history.
        payload = await _json(request)
        gateway = V1Gateway(request)
        if wants_ndjson(request):
            return classic_stream(gateway, "/assistant/turns", payload, turn_answer)
        reply = await gateway.call("POST", "/assistant/turns", json_body=payload)
        status, body = turn_answer(reply.status, reply.body)
        response = classic_json(body, status)
        if reply.headers.get("retry-after"):
            response.headers["Retry-After"] = reply.headers["retry-after"]
        return response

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
        if len(payload["code"]) > MAX_CODE_CHARS:
            return ClassicJSONResponse({"status": "error", "error": AI_TOO_LARGE_MESSAGE}, 413)
        reply = await V1Gateway(request).call("POST", "/assistant/reviews", json_body=payload)
        return ai_error(reply) if not reply.ok else classic_json(review_result(reply.body))

    return router
