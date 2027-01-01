"""Classic exam rooms, mentor side: rooms, rules, paper, datasets, media, lifecycle, archive.

| classic route (under /api/exam)                    | v1 route(s)                                            |
|----------------------------------------------------|--------------------------------------------------------|
| GET,POST /new-room-id                              | POST /room-ids (NDJSON progress kept)                  |
| POST   /room/create                                | POST /exams                                            |
| GET    /room/{id}                                  | GET /exams/{id} + GET /exams/{id}/participants         |
| DELETE /room/{id}                                  | DELETE /exams/{id}                                     |
| DELETE,POST /room/{id}/cleanup                     | DELETE /exams/{id}?force=true                          |
| POST   /room/{id}/settings                         | PATCH /exams/{id}/settings                             |
| POST   /room/{id}/schedule                         | PUT /exams/{id}/schedule (+ GET /notifications/...)    |
| POST   /room/{id}/questions                        | PUT /exams/{id}/questions                              |
| GET    /room/{id}/paper                            | GET /exams/{id}/archive                                |
| POST   /room/{id}/freeze                           | GET /exams/{id}, PUT questions, PUT .../answer-key     |
| GET    /room/{id}/question/{q}/expected-preview    | GET /exams/{id}/questions/{q}/expected-preview         |
| POST   /room/{id}/lock                             | POST /exams/{id}/lock or /unlock                       |
| POST   /room/{id}/start, /end                      | POST /exams/{id}/start, /end (+ notification status)   |
| POST   /room/{id}/warmup                           | POST /exams/{id}/warmup                                |
| POST   /room/{id}/email-details                    | POST /notifications/exams/{id}/details                 |
| GET    /room/{id}/archive[/download]               | GET /exams/{id}/archive[/download]                     |
| POST   /room/{id}/dataset, DELETE dataset/{d}      | POST/DELETE /exams/{id}/datasets[/{d}]                 |
| GET    /room/{id}/dataset/{d}/schema               | GET /exams/{id}/datasets/{d}/schema                    |
| POST   /room/{id}/question/{q}/media               | POST /media (or a chunked upload above 2 MB)           |
| POST   /room/{id}/question/{q}/media/chunk         | POST /media/uploads (open size, id from the client's)  |
|                                                    |   + PUT /media/uploads/{u}/chunks/{seq}                |
| POST   .../media/complete, .../media/abort         | POST .../complete, DELETE /media/uploads/{u}           |
| DELETE /room/{id}/question/{q}/media/{m}           | DELETE /media/{m}                                      |
| POST   /room/{id}/question/{q}/custom-verify       | POST /exams/{id}/runs (mode custom)                    |
| POST   /room/{id}/question/{q}/grading-inputs      | none: retired (410), as in the classic app             |
| POST   /room/{id}/generate_test_cases              | POST /exams/{id}/test-case-outputs                     |
| GET    /room/{id}/grading/{job}                    | GET /jobs/{job}                                        |
| POST   /api/exam/timer                             | POST /webhooks/exam-timer                              |
| POST   /api/exam/grading/drain                     | POST /jobs/drain                                       |
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from codeleaf.common.errors import AppError
from codeleaf.contracts import room_ids
from codeleaf.services.classic_api.gateway import ClassicJSONResponse, V1Gateway, V1Reply, refused_result
from codeleaf.services.classic_api.routes.exam_shapes import extended_ids
from codeleaf.services.classic_api.routes.exam_shapes import (
    NDJSON,
    classic_dataset,
    classic_failure,
    classic_meta,
    classic_job_pending,
    classic_ok,
    classic_participant,
    classic_question,
    classic_run_result,
    classic_settings_in,
    classic_settings_out,
    classic_submission,
    classic_work,
    epoch,
    failure_body,
    is_superseded,
    kicked_map,
    read_body,
    row_dicts,
    queue_place,
    split_job,
    v1_question,
    v1_question_from_view,
    work_outcome,
)

ROSTER_PAGE = 1000
ROSTER_PAGES = 5
STUDENT_PREVIEW = 100
CHUNK = 2 * 1024 * 1024


def _fail(message: str, status: int = 400, **extra: Any) -> JSONResponse:
    return ClassicJSONResponse({"status": "error", "error": message, **extra}, status_code=status)


def _exam(room_id: str) -> str:
    return f"/exams/{quote(room_ids.normalize(room_id), safe='')}"


# Pure shapes ------------------------------------------------------------------------------------
def python_type_names(sample: list[Any], fields: dict[str, str]) -> dict[str, str]:
    """The classic schema: Python type names from the sample, v1 names mapped for the rest."""
    schema: dict[str, str] = {}
    for doc in sample:
        if isinstance(doc, dict):
            for key, value in doc.items():
                schema.setdefault(key, type(value).__name__)
    mapping = {"string": "str", "number": "int", "bool": "bool", "array": "list", "object": "dict", "null": "NoneType"}
    for key, name in fields.items():
        schema.setdefault(key, mapping.get(name, name))
    return schema


def warmed(languages: list[str]) -> list[str]:
    return sorted({"c" if lang in ("c", "cpp") else lang for lang in languages})


def archive_shape(body: dict[str, Any]) -> dict[str, Any]:
    """The v1 archive as the classic archive (raw hashes keyed by id, as the classic export had them)."""
    exam = body.get("exam") or {}
    meta = classic_meta(exam)
    room_id = exam.get("roomId") or ""
    participants = body.get("participants") or []
    return {
        "roomId": room_id,
        "meta": {key: meta[key] for key in ("title", "mentorId", "timed", "duration", "status", "createdAt",
                                            "startedAt", "endedAt") if key in meta},
        "questions": [classic_question(q, room_id) for q in body.get("questions") or []],
        "datasets": {d["datasetId"]: {"name": d.get("name", ""), "collection": d.get("collection", ""),
                                      "docCount": len(d.get("documents") or [])} for d in body.get("datasets") or []},
        "participants": {p["studentId"]: {k: v for k, v in classic_participant(p).items()
                                          if k != "studentId"} for p in participants},
        "kicked": kicked_map(participants),
        "leaderboard": {row["studentId"]: row.get("score", 0) for row in body.get("leaderboard") or []
                        if not row.get("removed")},
        "submissions": {sid: {s["questionId"]: classic_submission(s) for s in subs}
                        for sid, subs in (body.get("submissions") or {}).items()},
    }


def paper_shape(body: dict[str, Any]) -> dict[str, Any]:
    exam = body.get("exam") or {}
    meta = classic_meta(exam)
    room_id = exam.get("roomId") or ""
    return {
        "title": meta["title"] or "Quiz", "timed": meta["timed"], "duration": meta["duration"],
        "fullscreenMode": meta["fullscreenMode"], "blockCopyPaste": meta["blockCopyPaste"],
        "strictProctoring": meta["strictProctoring"],
        "maxFullscreenExits": meta["maxFullscreenExits"], "maxCopyPasteAttempts": meta["maxCopyPasteAttempts"],
        "revealHiddenFailures": meta["revealHiddenFailures"],
        "questions": [classic_question(q, room_id) for q in body.get("questions") or []],
        "datasets": [{"datasetId": d["datasetId"], "name": d.get("name", ""), "collection": d.get("collection", ""),
                      "docs": d.get("documents") or []} for d in body.get("datasets") or []],
    }


def generated_outputs(body: Any) -> tuple[int, dict[str, Any]]:
    outputs = (body or {}).get("outputs") or []
    for case in outputs:
        if not case.get("ok"):
            detail = case.get("stderr") or case.get("stdout") or ""
            return 400, {"status": "error", "error": f"Execution failed: {detail}"}
    return 200, {"status": "ok", "outputs": [case.get("stdout", "") for case in outputs]}


def custom_verdict(body: Any) -> tuple[int, dict[str, Any]]:
    result = ((body or {}).get("results") or [{}])[0]
    expected = result.get("expected") or {}
    verdict = result.get("verdict") or "wrong_answer"
    if verdict == "no_reference":
        verdict = "wrong_answer"
    return 200, {"status": "ok", "results": [classic_run_result(result.get("actual"))], "verdict": verdict,
                 "expectedOutput": expected.get("stdout", ""), "executionOrigin": "remote"}


VERIFY_MESSAGES = {"EXAM_NOT_LIVE": "Exam is not live"}


def _participant_shapes() -> dict[str, Any]:
    from codeleaf.services.classic_api.routes import exam_participants as p

    return {
        "submit-coding": lambda b: (200, p.submit_shape(b, "coding")),
        "submit": lambda b: (200, p.submit_shape(b, "mcq")),
        "run-list": lambda b: (200, p.run_shape(b, True)),
        "run-one": lambda b: (200, p.run_shape(b, False)),
        "query": lambda b: (200, p.query_shape(b)),
    }


def exam_job_answer(job_id: str, status: int, body: Any) -> tuple[int, dict[str, Any]] | None:
    """The classic answer to ``GET /api/jobs/<id>`` for an exam job: the same shape the route that
    queued it answers inline, plus ``jobId``/``job``. None when the id carries no exam tag."""
    _, tag = split_job(job_id)
    shapes = _participant_shapes()
    if tag in ("verify", "generate"):
        shape = custom_verdict if tag == "verify" else generated_outputs
        messages = VERIFY_MESSAGES
    elif tag in shapes:
        shape, messages = shapes[tag], None
    else:
        return None
    if status == 202 and isinstance(body, dict) and "job" in body:
        return 200, classic_job_pending(body, tag)
    if is_superseded(status, body):
        return 200, {"status": "superseded", "job": "superseded", "jobId": job_id, "supersededBy": None}
    if 200 <= status < 300:
        code, data = shape(body if body is not None else {})
        return code, {**data, "jobId": job_id, "job": "done"}
    if tag in shapes:
        from codeleaf.services.classic_api.routes.exam_participants import error_outcome

        code, data = error_outcome(status, body)
    else:
        code, data = work_outcome(status, body, shape, messages)
    if code == 404:
        return 404, {"status": "error", "error": "Job not found"}
    return code, {**data, "jobId": job_id, "job": "failed"}


def job_shape(reply: V1Reply, job_id: str) -> JSONResponse:
    answer = exam_job_answer(job_id, reply.status, reply.body)
    if answer is not None:
        return ClassicJSONResponse(answer[1], status_code=answer[0])
    if reply.status == 202:
        job = (reply.body or {}).get("job") or {}
        return ClassicJSONResponse({"status": "queued", "job": job.get("state") or "queued", "jobId": job_id,
                                    **queue_place(job)})
    if reply.ok:
        result = reply.body if isinstance(reply.body, dict) else {"result": reply.body}
        return ClassicJSONResponse({"status": "ok", **result, "jobId": job_id, "job": "done"})
    if reply.status == 404:
        return _fail("Job not found", 404)
    return classic_failure(reply, jobId=job_id, job="failed")


# Helpers that call v1 --------------------------------------------------------------------------
def mask_email(address: str) -> str:
    """The classic API showed the recipient masked (``ab\u2022\u2022\u2022@example.com``)."""
    local, _, domain = str(address or "").partition("@")
    if not domain:
        return ""
    return (local[:2] + "\u2022" * 3 if len(local) > 2 else local[:1] + "\u2022" * 3) + "@" + domain


MAIL_WAIT_SECONDS = 4.0


async def _mail(gateway: V1Gateway, room_id: str, kind: str) -> dict[str, Any] | None:
    """The classic ``mail`` report, read from the notification service's delivery status.

    The classic API sent the mail within the request; the notification service
    delivers on the exam event, so a delivery still in flight is waited for briefly.
    """
    record = None
    deadline = asyncio.get_running_loop().time() + MAIL_WAIT_SECONDS
    while True:
        status = await gateway.call("GET", f"/notifications/exams/{quote(room_ids.normalize(room_id), safe='')}")
        record = (status.body or {}).get(kind) if status.ok and isinstance(status.body, dict) else None
        if (record and record.get("state") != "sending") or asyncio.get_running_loop().time() >= deadline:
            break
        await asyncio.sleep(0.25)
    session = await gateway.call("GET", "/auth/session")
    email = (((session.body or {}).get("user") or {}).get("email") or "") if session.ok else ""
    to = mask_email(email)
    if not record:
        return {"sent": False, "reason": "no_email"} if session.ok and not email else None
    if record.get("state") == "sent":
        return {"sent": True, "to": to}
    if record.get("state") == "failed":
        return {"sent": False, "reason": "error", "error": record.get("error") or "", "to": to}
    return {"sent": False, "reason": "sending"}


async def _roster(gateway: V1Gateway, room_id: str) -> list[dict[str, Any]] | None:
    items: list[dict[str, Any]] = []
    cursor = None
    for _ in range(ROSTER_PAGES):
        reply = await gateway.call("GET", f"{_exam(room_id)}/participants",
                                   params={"limit": ROSTER_PAGE, "cursor": cursor})
        if not reply.ok:
            return None if not items else items
        items.extend(reply.body.get("items") or [])
        cursor = reply.body.get("nextCursor")
        if not cursor:
            break
    return sorted(items, key=lambda p: (epoch(p.get("joinedAt")) or 0, p.get("studentId", "")))


def _upload_id(room_id: str, client_id: str) -> str:
    """The v1 upload id for a classic client upload id (same room and id -> same session)."""
    return hashlib.sha256(f"exam:{room_ids.normalize(room_id)}:{client_id}".encode()).hexdigest()[:32]


async def _form(request: Request) -> tuple[dict[str, str], Any]:
    try:
        form = await request.form()
    except Exception:  # noqa: BLE001 - not a form: treated as empty
        return {}, None
    fields = {k: v for k, v in form.items() if isinstance(v, str)}
    return fields, form.get("file") if not isinstance(form.get("file"), str) else None


# Router -------------------------------------------------------------------------------------------
def build_router() -> APIRouter:
    router = APIRouter(prefix="/api/exam", tags=["classic"])
    _room_routes(router)
    _rule_routes(router)
    _paper_routes(router)
    _dataset_routes(router)
    _media_routes(router)
    _lifecycle_routes(router)
    _result_routes(router)
    _work_routes(router)
    return router


async def _reserve(gateway: V1Gateway) -> tuple[int, dict[str, Any]]:
    try:
        reply = await gateway.call("POST", "/room-ids", json_body={"kind": "exam"})
    except AppError as refusal:   # maintenance; the answer may already have begun
        return refused_result(refusal)
    if reply.status in (401, 429):   # the form asks to sign in, or waits ``retryAfter`` seconds
        return failure_body(reply.status, reply.error)
    if not reply.ok:
        return 503, {"status": "error", "error": reply.error.get("message") or "Could not reserve a room ID"}
    body = reply.body
    return 200, {"status": "ok", "roomId": body["roomId"], "display": body["display"], "token": body["token"],
                 "expiresInSeconds": seconds_until(body.get("expiresAt"), datetime.now(timezone.utc))}


def seconds_until(moment: str | None, now: datetime) -> int:
    """Whole seconds from ``now`` to an ISO time (0 when unknown or past): independent of the browser's clock."""
    if not moment:
        return 0
    return max(0, int((datetime.fromisoformat(moment.replace("Z", "+00:00")) - now).total_seconds()))


def _progress(percent: float, label: str, detail: str = "", stage: str = "reserve") -> str:
    return json.dumps({"type": "progress", "percent": percent, "label": label, "detail": detail, "stage": stage},
                      separators=(",", ":")) + "\n"


def _room_routes(router: APIRouter) -> None:
    @router.api_route("/new-room-id", methods=["GET", "POST"])
    async def new_room_id(request: Request) -> Response:
        gateway = V1Gateway(request)
        if NDJSON not in (request.headers.get("accept") or ""):
            status, body = await _reserve(gateway)
            return ClassicJSONResponse(body, status_code=status)

        async def lines() -> AsyncIterator[str]:
            yield _progress(2, "Request received by the CodeLeaf server", stage="queued")
            yield _progress(5, "Creating room…", "Looking for a free room ID")
            status, body = await _reserve(gateway)
            if status == 200:
                yield _progress(95, "Room ID reserved", body["display"])
            yield json.dumps({"type": "result", "httpStatus": status, "data": body}, separators=(",", ":")) + "\n"

        return StreamingResponse(lines(), media_type=NDJSON,
                                 headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})

    @router.post("/room/create")
    async def create(request: Request) -> JSONResponse:
        body = await read_body(request)
        title = str(body.get("title", "Untitled Assessment") or "").strip()
        try:
            duration = int(float(body.get("duration") or 60))
            exits = int(float(body.get("maxFullscreenExits") or 5))
            copies = int(float(body.get("maxCopyPasteAttempts") or 3))
        except (TypeError, ValueError):
            return _fail("Duration and the proctoring limits must be numbers")
        if not title:
            return _fail("Title is required")
        on = lambda name: body.get(name) in (True, 1, "1", "true", "True")  # noqa: E731
        payload: dict[str, Any] = {
            "title": title[:120], "roomId": str(body.get("roomId") or ""),
            "reservationToken": str(body.get("roomIdToken") or ""),
            "settings": {"timed": on("timed"), "durationMinutes": max(1, min(duration, 300)),
                         "fullscreenRequired": on("fullscreenMode"), "blockCopyPaste": on("blockCopyPaste"),
                         "strictProctoring": on("strictProctoring"),
                         "maxFullscreenExits": max(1, min(exits, 20)),
                         "maxCopyPasteAttempts": max(1, min(copies, 50)),
                         "revealHiddenFailures": on("revealHiddenFailures")}}
        if body.get("scheduledStartAt") not in (None, "", 0, "0"):
            payload["schedule"] = {"startAt": body["scheduledStartAt"], "confirmed": False}
        reply = await V1Gateway(request).call("POST", "/exams", json_body=payload)
        if not reply.ok:
            return classic_failure(reply)
        view = reply.body
        schedule = view.get("schedule") or {}
        return classic_ok({"roomId": view["roomId"], "mentorId": view.get("mentorId"), "title": view.get("title"),
                           "scheduledStartAt": epoch(schedule.get("startAt"))})

    @router.get("/room/{room_id}")
    async def get_room(room_id: str, request: Request) -> JSONResponse:
        gateway = V1Gateway(request)
        reply = await gateway.call("GET", _exam(room_id))
        if not reply.ok:
            return classic_failure(reply)
        view = reply.body
        clean = view["roomId"]
        is_mentor = view.get("role") == "mentor"
        roster = await _roster(gateway, clean) or []
        participants = [classic_participant(p) for p in roster]
        count = int(view.get("participantCount") or len(participants))
        try:
            limit = int(request.query_params.get("participantsLimit") or 0)
        except ValueError:
            limit = 0
        if not is_mentor:
            participants = [{k: p[k] for k in ("studentId", "name", "rollNo", "branch", "section", "joinedAt")
                             if k in p} for p in participants][-STUDENT_PREVIEW:]
        if limit > 0:
            participants = participants[-limit:]
        if is_mentor:
            kicked, kicked_by = kicked_map(roster), None
        else:
            me = view.get("me") or {}
            removed = me.get("removed") if isinstance(me.get("removed"), dict) else {}
            kicked = {me["studentId"]: removed.get("reason") or "Removed by Mentor"} if removed else {}
            kicked_by = removed.get("by")
        return classic_ok({"roomId": clean, "meta": classic_meta(view),
                           "questions": [classic_question(q, clean) for q in view.get("questions") or []],
                           "participants": participants, "participantCount": count,
                           "datasets": [classic_dataset(d) for d in view.get("datasets") or []],
                           "kicked": kicked, "kickedBy": kicked_by, "isMentor": is_mentor})

    @router.delete("/room/{room_id}")
    async def delete_room(room_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("DELETE", _exam(room_id))
        if reply.error.get("code") in ("EXAM_STARTED", "EXAM_ENDED", "EXAM_NOT_LIVE", "CONFLICT"):
            return _fail("The exam has already started, so the paper can no longer be discarded", 409, code="STARTED")
        if not reply.ok:
            return classic_failure(reply)
        return classic_ok({"message": "Room and all associated data permanently deleted"})

    @router.api_route("/room/{room_id}/cleanup", methods=["DELETE", "POST"])
    async def cleanup(room_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("DELETE", _exam(room_id), params={"force": "true"})
        return classic_ok({}) if reply.ok else classic_failure(reply)


def _rule_routes(router: APIRouter) -> None:
    @router.post("/room/{room_id}/settings")
    async def settings(room_id: str, request: Request) -> JSONResponse:
        sent = (await read_body(request)).get("settings") or {}
        if not isinstance(sent, dict):
            sent = {}
        reply = await V1Gateway(request).call("PATCH", f"{_exam(room_id)}/settings",
                                              json_body=classic_settings_in(sent))
        if not reply.ok:
            return classic_failure(reply)
        return classic_ok({"settings": classic_settings_out(sent, reply.body.get("settings") or {})})

    @router.post("/room/{room_id}/schedule")
    async def schedule(room_id: str, request: Request) -> JSONResponse:
        body = await read_body(request)
        gateway = V1Gateway(request)
        start = body.get("scheduledStartAt")
        payload = {"startAt": None if start in (None, "", 0, "0") else start, "confirmed": bool(body.get("ready")),
                   "tzOffsetMinutes": int(body.get("tzOffsetMinutes") or 0),
                   "tzLabel": str(body.get("tzLabel") or "UTC")[:64]}
        reply = await gateway.call("PUT", f"{_exam(room_id)}/schedule", json_body=payload)
        if not reply.ok:
            return classic_failure(reply)
        current = reply.body.get("schedule") or {}
        at, ready = epoch(current.get("startAt")), bool(current.get("startAt") and current.get("confirmed"))
        mail = await _mail(gateway, room_id, "scheduled") if at and ready else None
        return classic_ok({"scheduledStartAt": at, "scheduleReady": ready, "mail": mail})


def _paper_routes(router: APIRouter) -> None:
    @router.post("/room/{room_id}/questions")
    async def save_questions(room_id: str, request: Request) -> JSONResponse:
        questions = (await read_body(request)).get("questions") or []
        payload = {"questions": [v1_question(q) for q in questions if isinstance(q, dict)]}
        reply = await V1Gateway(request).call("PUT", f"{_exam(room_id)}/questions", json_body=payload)
        if not reply.ok:
            return classic_failure(reply)
        schedule = reply.body.get("schedule") or {}
        return classic_ok({"count": int(reply.body.get("questionCount") or 0),
                           "scheduleReady": bool(schedule.get("startAt") and schedule.get("confirmed"))})

    @router.get("/room/{room_id}/paper")
    async def paper(room_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", f"{_exam(room_id)}/archive")
        return classic_ok(paper_shape(reply.body)) if reply.ok else classic_failure(reply)

    @router.post("/room/{room_id}/freeze")
    async def freeze(room_id: str, request: Request) -> JSONResponse:
        body = await read_body(request)
        question_id = str(body.get("questionId") or "")
        dataset_ids = body.get("datasetIds") or ([body["datasetId"]] if body.get("datasetId") else [])
        query = str(body.get("query") or "").strip()
        if not question_id or not dataset_ids or not query:
            return _fail("questionId, datasetIds, and query are required")
        gateway = V1Gateway(request)
        exam = await gateway.call("GET", _exam(room_id))
        if not exam.ok:
            return classic_failure(exam)
        if exam.body.get("role") != "mentor":
            return _fail("Unauthorized", 403)
        kind = "sql_query" if "sql" in (body.get("queryType"), body.get("type")) else "mongo_query"
        paper = [v1_question_from_view(q) for q in exam.body.get("questions") or []]
        target = next((q for q in paper if q["id"] == question_id), None)
        if target is None:
            return _fail("Question not found", 404)
        wanted = {"datasetIds": [str(d) for d in dataset_ids], "expectedQuery": query,
                  "orderSensitive": (target.get("query") or {}).get("orderSensitive", False)}
        if target["type"] != kind or {k: (target.get("query") or {}).get(k) for k in wanted} != wanted:
            target.update({"type": kind, "query": wanted, "mcq": None, "coding": None})
            saved = await gateway.call("PUT", f"{_exam(room_id)}/questions",
                                       json_body={"questions": [{k: v for k, v in q.items() if v is not None}
                                                                for q in paper]})
            if not saved.ok:
                return classic_failure(saved)
        key = await gateway.call("PUT", f"{_exam(room_id)}/questions/{quote(question_id, safe='')}/answer-key")
        if not key.ok:
            return classic_failure(key)
        rows = row_dicts(key.body.get("columns"), list(key.body.get("preview") or [])[:3])
        return classic_ok({"questionId": question_id, "docCount": int(key.body.get("count") or 0),
                           "preview": extended_ids(rows)})

    @router.get("/room/{room_id}/question/{question_id}/expected-preview")
    async def expected_preview(room_id: str, question_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call(
            "GET", f"{_exam(room_id)}/questions/{quote(question_id, safe='')}/expected-preview")
        if not reply.ok:
            return classic_failure(reply, {"ANSWER_KEY_MISSING": "'No frozen answer found'",
                                           "QUESTION_NOT_FOUND": "'No frozen answer found'"})
        rows = row_dicts(reply.body.get("columns"), list(reply.body.get("preview") or [])[:5])
        out = {"docCount": int(reply.body.get("count") or 0), "preview": extended_ids(rows)}
        if "columns" in reply.body:
            out["columns"] = reply.body["columns"]
        return classic_ok(out)


def _dataset_routes(router: APIRouter) -> None:
    @router.post("/room/{room_id}/dataset")
    async def upload_dataset(room_id: str, request: Request) -> JSONResponse:
        body = await read_body(request)
        docs = body.get("docs", [])
        if not isinstance(docs, list):
            return _fail("docs must be a JSON array")
        name = str(body.get("name", "dataset") or "").strip() or "dataset"
        reply = await V1Gateway(request).call("POST", f"{_exam(room_id)}/datasets",
                                              json_body={"name": name[:80], "documents": docs})
        return classic_ok(classic_dataset(reply.body)) if reply.ok else classic_failure(reply)

    @router.delete("/room/{room_id}/dataset/{dataset_id}")
    async def delete_dataset(room_id: str, dataset_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("DELETE", f"{_exam(room_id)}/datasets/{quote(dataset_id, safe='')}")
        if reply.ok or reply.error.get("code") == "DATASET_NOT_FOUND":
            return classic_ok({})
        return classic_failure(reply)

    @router.get("/room/{room_id}/dataset/{dataset_id}/schema")
    async def dataset_schema(room_id: str, dataset_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call(
            "GET", f"{_exam(room_id)}/datasets/{quote(dataset_id, safe='')}/schema")
        if not reply.ok:
            return classic_failure(reply, {"DATASET_NOT_FOUND": "'Dataset not found'"})
        sample = list(reply.body.get("sample") or [])
        return classic_ok({"schema": python_type_names(sample, reply.body.get("fields") or {}),
                           "collection": reply.body.get("collection", ""),
                           "docCount": int(reply.body.get("docCount") or 0), "sampleDocs": sample[:5]})


def _media_item(ref: dict[str, Any], room_id: str) -> dict[str, Any]:
    mime = ref.get("mimeType") or ""
    return {"id": ref["id"], "url": f"/api/exam/room/{room_ids.normalize(room_id)}/media/{ref['id']}",
            "type": "video" if mime.startswith("video/") else "image", "mime": mime,
            "name": ref.get("name") or "media", "size": int(ref.get("size") or 0)}


def _media_routes(router: APIRouter) -> None:
    @router.post("/room/{room_id}/question/{question_id}/media")
    async def upload_media(room_id: str, question_id: str, request: Request) -> JSONResponse:
        _, file = await _form(request)
        if file is None:
            return _fail("No file was uploaded")
        data = await file.read()
        name = file.filename or "media"
        kind = file.content_type or "application/octet-stream"
        gateway = V1Gateway(request)
        scope = room_ids.normalize(room_id)
        if len(data) <= CHUNK:
            reply = await gateway.call("POST", "/media", data={"scopeKind": "exam", "scopeId": scope},
                                       files={"file": (name, data, kind)})
        else:
            reply = await gateway.call("POST", "/media/uploads", json_body={
                "scopeKind": "exam", "scopeId": scope, "filename": name, "contentType": kind, "size": len(data)})
            if reply.ok:
                upload = reply.body["uploadId"]
                pieces = [data[i:i + CHUNK] for i in range(0, len(data), CHUNK)]
                for seq, piece in enumerate(pieces):
                    put = await gateway.call("PUT", f"/media/uploads/{upload}/chunks/{seq}", content=piece)
                    if not put.ok:
                        return classic_failure(put)
                reply = await gateway.call("POST", f"/media/uploads/{upload}/complete",
                                           json_body={"totalChunks": len(pieces)})
        return classic_ok({"media": _media_item(reply.body, room_id)}) if reply.ok else _media_failure(reply)

    @router.post("/room/{room_id}/question/{question_id}/media/chunk")
    async def media_chunk(room_id: str, question_id: str, request: Request) -> JSONResponse:
        fields, file = await _form(request)
        client_id = str(fields.get("uploadId") or "").strip()
        seq = str(fields.get("seq") or "").strip()
        if not client_id or not seq.isdigit() or file is None:
            return _fail("uploadId, seq and file are required")
        data = await file.read()
        gateway = V1Gateway(request)
        upload = _upload_id(room_id, client_id)
        started = await gateway.call("POST", "/media/uploads", json_body={
            "scopeKind": "exam", "scopeId": room_ids.normalize(room_id), "filename": file.filename or "media",
            "contentType": file.content_type or "image/png", "uploadId": upload})
        if not started.ok:
            return _media_failure(started)
        put = await gateway.call("PUT", f"/media/uploads/{upload}/chunks/{int(seq)}", content=data)
        if not put.ok:
            return _media_failure(put)
        return classic_ok({"chunk": {"uploadId": client_id, "seq": int(seq), "size": len(data)}})

    @router.post("/room/{room_id}/question/{question_id}/media/complete")
    async def media_complete(room_id: str, question_id: str, request: Request) -> JSONResponse:
        body = await read_body(request)
        client_id = str(body.get("uploadId") or "").strip()
        try:
            total = int(body.get("totalChunks") or 0)
        except (TypeError, ValueError):
            total = 0
        if not client_id or total < 1:
            return _fail("uploadId and totalChunks are required")
        reply = await V1Gateway(request).call("POST", f"/media/uploads/{_upload_id(room_id, client_id)}/complete",
                                              json_body={"totalChunks": total})
        return classic_ok({"media": _media_item(reply.body, room_id)}) if reply.ok else _media_failure(reply)

    @router.post("/room/{room_id}/question/{question_id}/media/abort")
    async def media_abort(room_id: str, question_id: str, request: Request) -> JSONResponse:
        client_id = str((await read_body(request)).get("uploadId") or "").strip()
        if not client_id:
            return classic_ok({"removed": 0})
        reply = await V1Gateway(request).call("DELETE", f"/media/uploads/{_upload_id(room_id, client_id)}")
        return classic_ok({"removed": 1 if reply.status == 204 else 0}) if reply.ok else _media_failure(reply)

    @router.delete("/room/{room_id}/question/{question_id}/media/{media_id}")
    async def delete_media(room_id: str, question_id: str, media_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("DELETE", f"/media/{quote(media_id, safe='')}")
        if reply.ok or reply.status == 404:
            return classic_ok({"media": {"id": media_id, "deleted": reply.ok}})
        return _media_failure(reply)


def _media_failure(reply: V1Reply) -> JSONResponse:
    if reply.status in (401, 403, 404, 429):
        return classic_failure(reply, {"FORBIDDEN": "Unauthorized"})
    return _fail(reply.error.get("message") or "Unable to store media right now", 400)


def _lifecycle_routes(router: APIRouter) -> None:
    @router.post("/room/{room_id}/lock")
    async def lock(room_id: str, request: Request) -> JSONResponse:
        locked = bool((await read_body(request)).get("isLocked", True))
        reply = await V1Gateway(request).call("POST", f"{_exam(room_id)}/{'lock' if locked else 'unlock'}")
        return classic_ok({"isLocked": locked}) if reply.ok else classic_failure(reply)

    @router.post("/room/{room_id}/start")
    async def start(room_id: str, request: Request) -> JSONResponse:
        body = await read_body(request)
        gateway = V1Gateway(request)
        reply = await gateway.call("POST", f"{_exam(room_id)}/start", json_body={
            "overrideSchedule": bool(body.get("overrideSchedule")),
            "tzOffsetMinutes": int(body.get("tzOffsetMinutes") or 0),
            "tzLabel": str(body.get("tzLabel") or "UTC")[:64]})
        if reply.error.get("code") == "EXAM_SCHEDULED":
            details = reply.error.get("details") or {}
            return _fail(reply.error.get("message") or "", 409, code="SCHEDULED",
                         scheduledStartAt=epoch(details.get("scheduledStartAt")))
        if not reply.ok:
            return classic_failure(reply, {"EXAM_ENDED": "This exam has already ended"})
        already = bool(reply.body.get("alreadyLive"))
        mail = None if already else await _mail(gateway, room_id, "started")
        return classic_ok({"startedAt": epoch(reply.body.get("startedAt")), "alreadyLive": already, "mail": mail})

    @router.post("/room/{room_id}/end")
    async def end(room_id: str, request: Request) -> JSONResponse:
        gateway = V1Gateway(request)
        reply = await gateway.call("POST", f"{_exam(room_id)}/end")
        if not reply.ok:
            return classic_failure(reply)
        mail = await _mail(gateway, room_id, "results") or {"sent": False, "reason": "sending"}
        return classic_ok({"endedAt": epoch(reply.body.get("endedAt")), "mail": mail})

    @router.post("/room/{room_id}/warmup")
    async def warmup(room_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("POST", f"{_exam(room_id)}/warmup")
        languages = (reply.body or {}).get("languages", []) if reply.ok else []
        return classic_ok({"warmed": warmed(languages)})   # warming is best effort, as before

    @router.post("/room/{room_id}/email-details")
    async def email_details(room_id: str, request: Request) -> JSONResponse:
        body = await read_body(request)
        try:
            reply = await V1Gateway(request).call(
                "POST", f"/notifications/exams/{quote(room_ids.normalize(room_id), safe='')}/details",
                json_body={"tzOffsetMinutes": max(-840, min(int(body.get("tzOffsetMinutes") or 0), 840)),
                           "tzLabel": str(body.get("tzLabel") or "")[:12]})
        except Exception:  # noqa: BLE001 - the v1 route can fail unhandled (e.g. no mentor email on file)
            message = "The email could not be sent."
            return _fail(message, 502, mail={"sent": False, "reason": "error", "error": message})
        if reply.ok:
            return classic_ok({"mail": {"sent": True, "to": reply.body.get("to", ""),
                                        "kind": reply.body.get("kind")}})
        if reply.status in (401, 403, 404, 429):
            return classic_failure(reply, {"FORBIDDEN": "Unauthorized"})
        message = reply.error.get("message") or "The email could not be sent."
        return _fail(message, 502, mail={"sent": False, "reason": "error", "error": message})


def _result_routes(router: APIRouter) -> None:
    @router.get("/room/{room_id}/archive")
    async def archive(room_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", f"{_exam(room_id)}/archive")
        return classic_ok(archive_shape(reply.body)) if reply.ok else classic_failure(reply)

    @router.get("/room/{room_id}/archive/download")
    async def archive_download(room_id: str, request: Request) -> Response:
        reply = await V1Gateway(request).call("GET", f"{_exam(room_id)}/archive/download", params={
            "exp": request.query_params.get("exp"), "sig": request.query_params.get("sig")})
        if reply.status == 404:
            return _fail("This exam's data has already been deleted.", 404)
        if not reply.ok:
            return _fail("This download link is invalid or has expired.", 403)
        body = reply.body if isinstance(reply.body, dict) else json.loads(reply.body)
        clean = room_ids.normalize(room_id)
        return Response(json.dumps({"status": "ok", **archive_shape(body)}, default=str), media_type="application/json",
                        headers={"Content-Disposition": f'attachment; filename="codeleaf-exam-{clean}-archive.json"',
                                 "Cache-Control": "no-store"})

    @router.get("/room/{room_id}/grading/{job_id}")
    async def grading(room_id: str, job_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", f"/jobs/{quote(split_job(job_id)[0], safe='')}")
        return job_shape(reply, job_id)

    @router.post("/grading/drain")
    async def drain(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call(
            "POST", "/jobs/drain", headers={"x-drain-secret": request.headers.get("x-grading-secret", "")})
        if not reply.ok:
            return _fail("Not found", 404)
        return classic_ok({"graded": reply.body.get("finished", 0) if isinstance(reply.body, dict) else 0})

    @router.post("/timer")
    async def timer(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call(
            "POST", "/webhooks/exam-timer",
            content=await request.body(),
            headers={"upstash-signature": request.headers.get("upstash-signature", ""),
                     "content-type": "application/json"})
        if reply.status == 401:
            return _fail("invalid signature", 401)
        if reply.status in (400, 422):
            return _fail("bad body", 400)
        if not reply.ok:
            return _fail(reply.error.get("message") or "Timer failed", reply.status)
        return classic_ok(reply.body if isinstance(reply.body, dict) else {})


def _work_routes(router: APIRouter) -> None:
    @router.post("/room/{room_id}/question/{question_id}/grading-inputs")
    async def grading_inputs(room_id: str, question_id: str) -> JSONResponse:
        return _fail("On-device grading has been retired; submissions are graded on the server.", 410)

    @router.post("/room/{room_id}/question/{question_id}/custom-verify")
    async def custom_verify(room_id: str, question_id: str, request: Request) -> Response:
        body = await read_body(request)
        stdin = str(body.get("stdin") or "")
        if not str(body.get("studentId") or ""):
            return _fail("studentId is required")
        if not stdin.strip():
            return _fail("Custom input is empty")
        if len(stdin) > 64 * 1024:
            return _fail("Custom input is too large")
        payload = {"questionId": question_id, "language": str(body.get("language") or "python"),
                   "code": str(body.get("code") or ""), "mode": "custom", "stdin": stdin}
        return await classic_work(request, f"{_exam(room_id)}/runs", payload, custom_verdict,
                                  VERIFY_MESSAGES, tag="verify")

    @router.post("/room/{room_id}/generate_test_cases")
    async def generate_test_cases(room_id: str, request: Request) -> Response:
        body = await read_body(request)
        payload = {"language": str(body.get("language") or "python"),
                   "editorialCode": str(body.get("editorialCode") or ""),
                   "inputs": [str(i) for i in body.get("inputs") or []],
                   "templateType": str(body.get("templateType") or "scratch"),
                   "driverCode": str(body.get("driverCode") or "")}
        return await classic_work(request, f"{_exam(room_id)}/test-case-outputs", payload, generated_outputs,
                                  tag="generate")

