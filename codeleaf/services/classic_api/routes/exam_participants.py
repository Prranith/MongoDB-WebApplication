"""Classic exam routes used by students and by the mentor's live monitoring.

| classic route (all under /api/exam/room/{room_id})  | v1 route(s) (under /api/v1)                                  |
|------------------------------------------------------|--------------------------------------------------------------|
| POST   /join                                         | POST /exams/{id}/participants                                |
| GET    /status?studentId=                            | GET  /exams/{id}/status                                      |
| GET    /kicked                                       | GET  /exams/{id}/participants?state=removed (every page)     |
| POST   /submit             (JSON or NDJSON progress) | POST /exams/{id}/submissions                                 |
| POST   /run                (JSON or NDJSON progress) | POST /exams/{id}/runs                                        |
| POST   /query                                        | POST /exams/{id}/queries                                     |
| GET    /leaderboard                                  | GET  /exams/{id}/leaderboard + GET /exams/{id}/status        |
| DELETE /student/{sid}?keepInLeaderboard=             | DELETE /exams/{id}/participants/{sid}?keepScore=             |
| POST   /student/{sid}/finish                         | POST /exams/{id}/participants/{sid}/finish                   |
| POST   /student/{sid}/reallow                        | POST /exams/{id}/participants/{sid}/reinstate                |
| POST   /student/{sid}/self-kick                      | POST /exams/{id}/participants/{sid}/withdraw                 |
| GET    /student/{sid}/submissions                    | GET  /exams/{id}/participants/{sid}/submissions + GET /exams/{id} |
| POST   /student/{sid}/violation                      | POST /proctoring/exams/{id}/participants/{sid}/violations    |
| GET    /media/{media_id}                             | GET  /media/{media_id} (streamed)                            |

Identity always comes from the session (the v1 routes check it); the classic
``studentId``/``mentorId`` parameters are only used where the old answers named them.
Queued work (202 from v1) is answered the classic way, ``{"status": "queued", "jobId", ...}``.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from codeleaf.services.classic_api.gateway import ClassicJSONResponse, V1Gateway, V1Reply, classic_error, classic_json
from codeleaf.services.classic_api.routes.exam_shapes import extended_ids, row_dicts, tag_job

NDJSON = "application/x-ndjson"
REMOVED_BY_MENTOR = "Removed by Mentor"          # the old UI compares this text exactly
V1_REMOVED_BY_MENTOR = "removed by mentor"
VIOLATION_TYPES = {"fullscreen_exit": "fullscreen_exit", "copy_paste_attempt": "copy_paste"}
QUESTION_TYPES = {"mongo_query": "query", "sql_query": "sql"}
VERDICTS = {"accepted": "Accepted", "wrong_answer": "Wrong Answer", "runtime_error": "Runtime Error",
            "time_limit_exceeded": "Time Limit Exceeded", "compilation_error": "Compilation Error",
            "restricted": "Runtime Error", "unavailable": "Runtime Error", "partial": "Wrong Answer"}
ERROR_VERDICTS = {"runtime_error", "time_limit_exceeded", "compilation_error", "restricted", "unavailable"}
RUN_STATUS_VERDICTS = {"timeout": "Time Limit Exceeded", "compile_error": "Compilation Error"}
ROSTER_PAGE = 1000


# Small conversions ------------------------------------------------------------------------
def epoch(value: Any) -> int | None:
    """ISO-8601 (v1) -> epoch seconds (classic)."""
    if not value:
        return None
    try:
        return int(datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp())
    except ValueError:
        return None


def number(value: Any) -> Any:
    """Flask wrote whole scores as integers (2, not 2.0)."""
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def kick_reason(reason: Any) -> str:
    text = str(reason or "")
    return REMOVED_BY_MENTOR if not text or text.lower() == V1_REMOVED_BY_MENTOR else text


def room_path(room_id: str, path: str = "") -> str:
    return f"/exams/{quote(room_id, safe='')}{path}"


#: v1 error code -> the text the classic API answered with (``str(KeyError(..))`` kept its quotes).
OLD_TEXTS = {
    "NOT_EXAM_MENTOR": "Unauthorized",
    "NOT_A_PARTICIPANT": "This student record belongs to another account",
    "QUESTION_NOT_FOUND": "'Question not found'",
    "PARTICIPANT_NOT_FOUND": "'Student not found'",
    "DATASET_NOT_FOUND": "'Dataset not found'",
    "EXAM_NOT_FOUND": "'Room not found'",
}


def old_text(status: int, code: str, message: str) -> str:
    """The classic error text for a v1 error."""
    if status == 404 and code in ("NOT_FOUND", "EXAM_NOT_FOUND") and "exam" in message.lower():
        return OLD_TEXTS["EXAM_NOT_FOUND"]
    return OLD_TEXTS.get(code, message)


def error(reply: V1Reply, **extra: Any) -> JSONResponse:
    """A v1 error the classic way: ``{"status": "error", "error": message, "code": ...}``."""
    message = old_text(reply.status, str(reply.error.get("code") or ""), str(reply.error.get("message") or ""))
    return classic_error(reply, message=message or None, status="error", **extra)


def plain_error(text: str, status: int, **extra: Any) -> JSONResponse:
    return ClassicJSONResponse({"status": "error", "error": text, **extra}, status_code=status)


def queued(body: dict[str, Any], tag: str = "") -> dict[str, Any]:
    job = body.get("job") or {}
    out = {"status": "queued", "jobId": tag_job(job.get("id"), tag), "job": job.get("state") or "queued"}
    if job.get("position") is not None:
        out["position"] = job["position"]
    return out


# Shapers (pure) -------------------------------------------------------------------------------
def join_shape(body: dict[str, Any]) -> tuple[dict[str, Any], int]:
    me = body.get("participant") or {}
    removed = me.get("removed")
    if removed:
        return {"status": "error", "error": "kicked", "message": kick_reason(removed.get("reason"))}, 403
    if me.get("finished"):
        return {"status": "error", "error": "already_submitted",
                "message": "Thanks for writing the test. Your test is already submitted."}, 403
    return {"status": "ok", "studentId": me.get("studentId"), "roomId": body.get("roomId"),
            "roomTitle": body.get("title"), "roomStatus": body.get("status"),
            "isLocked": bool(body.get("locked"))}, 200


def status_shape(body: dict[str, Any], student_id: str) -> dict[str, Any]:
    me = body.get("me") or {}
    mine = bool(me) and (not student_id or me.get("studentId") == student_id)
    removed = me.get("removed") if mine else None
    schedule = body.get("schedule") or {}
    return {
        "status": "ok", "roomStatus": body.get("status") or "waiting",
        "startedAt": epoch(body.get("startedAt")), "endedAt": epoch(body.get("endedAt")),
        "paperVersion": str(body.get("paperVersion") or ""),
        "participantCount": int(body.get("participantCount") or 0),
        "finished": bool(mine and me.get("finished")),
        "scheduledStartAt": epoch(schedule.get("startAt")), "scheduleReady": bool(schedule.get("confirmed")),
        "serverTime": epoch(body.get("serverTime")),
        "kicked": {me["studentId"]: kick_reason(removed.get("reason"))} if removed else {},
    }


def kicked_entry(item: dict[str, Any]) -> dict[str, Any]:
    removed = item.get("removed") or {}
    violations = item.get("violations") or {}
    entry = {"studentId": item.get("studentId"), "name": item.get("name"), "rollNo": item.get("rollNo"),
             "branch": item.get("branch"), "section": item.get("section"),
             "joinedAt": epoch(item.get("joinedAt")) or 0, "finished": bool(item.get("finished")),
             "kickReason": kick_reason(removed.get("reason")),
             "fullscreenExits": int(violations.get("fullscreenExits") or 0),
             "copyPasteAttempts": int(violations.get("copyPasteAttempts") or 0)}
    if item.get("finishedAt"):
        entry["finishedAt"] = epoch(item["finishedAt"])
    if violations.get("lastFlaggedAt"):
        entry["lastFlaggedAt"] = epoch(violations["lastFlaggedAt"])
    return entry


def leaderboard_row(row: dict[str, Any], started_at: int | None, remaining: Any) -> dict[str, Any]:
    violations = row.get("violations") or {}
    fullscreen = int(violations.get("fullscreenExits") or 0)
    copy_paste = int(violations.get("copyPasteAttempts") or 0)
    timed = remaining is not None and bool(started_at)
    return {
        "studentId": row.get("studentId"), "name": row.get("name", "Unknown"), "rollNo": row.get("rollNo", "-"),
        "branch": row.get("branch", "-"), "totalScore": int(float(row.get("score") or 0)),
        "answered": int(row.get("answered") or 0), "correct": int(row.get("correct") or 0),
        "lastSubmission": epoch(row.get("lastSubmissionAt")) or 0, "joinedAt": epoch(row.get("joinedAt")) or 0,
        "isBlocked": bool(row.get("removed")),
        "blockReason": kick_reason(row.get("removedReason")) if row.get("removed") else "",
        "fullscreenExits": fullscreen, "copyPasteAttempts": copy_paste, "flagCount": fullscreen + copy_paste,
        "lastFlaggedAt": epoch(violations.get("lastFlaggedAt")) or 0, "rank": row.get("rank"),
        "startedAt": started_at if timed else 0, "remainingSeconds": remaining if timed else None,
    }


def leaderboard_shape(body: dict[str, Any], status: dict[str, Any]) -> dict[str, Any]:
    started_at = epoch(status.get("startedAt"))
    remaining = status.get("remainingSeconds")
    return {"status": "ok",
            "leaderboard": [leaderboard_row(r, started_at, remaining) for r in body.get("items", [])],
            "total": body.get("total", 0), "offset": body.get("offset", 0), "nextCursor": body.get("nextCursor"),
            "hasMore": bool(body.get("hasMore")), "maxScore": int(float(body.get("maxScore") or 0)),
            "totalQuestions": body.get("questionCount", 0)}


def submission_record(item: dict[str, Any], multi_select: bool | None) -> dict[str, Any]:
    kind = QUESTION_TYPES.get(item.get("questionType"), item.get("questionType"))
    answer = item.get("answer") or {}
    graded = item.get("graded") or {}
    submitted, drafted = epoch(item.get("submittedAt")), epoch(item.get("draftSavedAt"))
    record: dict[str, Any] = {"type": kind, "score": number(graded.get("score", 0)),
                              "isAutoSave": not graded or bool(drafted and (not submitted or drafted > submitted)),
                              "submittedAt": max(submitted or 0, drafted or 0)}
    if kind == "mcq":
        chosen = list(answer.get("selectedOptions") or [])
        if multi_select or (multi_select is None and len(chosen) > 1):
            record["selectedOptions"] = chosen
        else:
            record["selectedOption"] = chosen[0] if chosen else None
    elif kind == "coding":
        record.update({"code": answer.get("code", ""), "language": answer.get("language", ""),
                       "allPassed": bool(graded.get("correct")), "passedCount": int(graded.get("passed") or 0),
                       "totalCount": int(graded.get("total") or 0)})
    else:
        record["query"] = answer.get("query", "")
    return record


def submissions_shape(body: dict[str, Any], multi: dict[str, bool]) -> dict[str, Any]:
    return {"status": "ok", "submissions": {item["questionId"]: submission_record(item, multi.get(item["questionId"]))
                                            for item in body.get("items", [])}}


def verdict_text(value: Any) -> str:
    return VERDICTS.get(str(value or ""), str(value or "").replace("_", " ").title())


def graded_case(case: dict[str, Any], numbers: dict[str, int], revealed: dict[str, Any] | None) -> dict[str, Any]:
    entry: dict[str, Any] = {"verdict": verdict_text(case.get("verdict")), "passed": bool(case.get("passed"))}
    if case.get("hidden"):
        numbers["hidden"] += 1
        entry.update({"kind": "hidden", "label": f"Hidden case {numbers['hidden']}"})
        if revealed and revealed.get("index") == case.get("index"):
            entry["detail"] = {"expected": revealed.get("expectedOutput", ""),
                               "stdout": revealed.get("actualOutput", ""), "truncated": False}
    else:
        numbers["sample"] += 1
        failed = not case.get("passed") and case.get("verdict") in ERROR_VERDICTS
        output = case.get("actualOutput", "") or ""
        entry.update({"kind": "sample", "label": f"Case {numbers['sample']}", "input": case.get("input", ""),
                      "expected": case.get("expectedOutput", ""), "stdout": "" if failed else output,
                      "stderr": output if failed else ""})
    return entry


def submit_shape(body: dict[str, Any], question_type: str) -> dict[str, Any]:
    if body.get("autosaved"):
        return {"status": "ok", "score": number(body.get("score", 0)), "maxMarks": number(body.get("maxScore", 0)),
                "autoSaved": True}
    out: dict[str, Any] = {"status": "ok", "score": number(body.get("score", 0)),
                           "maxMarks": number(body.get("maxScore", 0)), "correct": bool(body.get("correct"))}
    if body.get("dryRun"):
        out["dryRun"] = True
    if question_type == "coding":
        numbers = {"sample": 0, "hidden": 0}
        cases = [graded_case(c, numbers, body.get("revealed")) for c in body.get("cases") or []]
        failing = next((c["verdict"] for c in cases if not c["passed"]), "")
        verdict = "Accepted" if body.get("verdict") == "accepted" else (failing or verdict_text(body.get("verdict")))
        out.update({"passedCount": int(body.get("passed") or 0), "totalCount": int(body.get("total") or 0),
                    "cases": cases, "verdict": verdict, "error": body.get("error") or "",
                    "runtimeMs": body.get("runtimeMs") or 0})
    return out


def run_case_verdict(case: dict[str, Any]) -> str:
    if case.get("passed"):
        return "Accepted"
    status = str(case.get("status") or "")
    if status in RUN_STATUS_VERDICTS:
        return RUN_STATUS_VERDICTS[status]
    if not case.get("ok") or case.get("exitCode"):
        return "Runtime Error"
    return "Wrong Answer"


def plain_run(case: dict[str, Any] | None) -> dict[str, Any]:
    if not case:
        return {"stdout": "", "stderr": "Execution returned no result", "code": 1, "output": ""}
    stdout, stderr = case.get("stdout") or "", case.get("stderr") or ""
    return {"stdout": stdout, "stderr": stderr, "code": int(case.get("exitCode") or 0), "output": stdout + stderr}


def run_shape(body: dict[str, Any], stdins_given: bool) -> dict[str, Any]:
    if body.get("mode") == "custom":
        results = [plain_run(r.get("actual")) for r in body.get("results") or []]
        if stdins_given:
            return {"status": "ok", "results": results}
        return {"status": "ok", **(results[0] if results else plain_run(None))}
    raw = body.get("cases") or []
    runtime = sum(int(c.get("durationMs") or 0) for c in raw) or int((body.get("plain") or {}).get("durationMs") or 0)
    if not raw:
        return {"status": "ok", "graded": False, "passed": 0, "total": 0, "runtimeMs": runtime, "cases": [],
                "error": "", "plain": plain_run(body.get("plain"))}
    cases = [{"verdict": run_case_verdict(c), "passed": bool(c.get("passed")), "kind": "sample",
              "label": f"Case {i}", "input": c.get("input", ""), "expected": c.get("expectedOutput", ""),
              "stdout": c.get("stdout") or "", "stderr": c.get("stderr") or ""} for i, c in enumerate(raw, start=1)]
    passed = sum(1 for c in cases if c["passed"])
    errors = {c["stderr"].strip() for c in cases}
    shared = next(iter(errors)) if passed == 0 and len(errors) == 1 else ""
    return {"status": "ok", "graded": False, "runtimeMs": runtime, "cases": cases, "passed": passed,
            "total": len(cases), "error": shared}


def query_shape(body: dict[str, Any]) -> dict[str, Any]:
    if body.get("kind") == "sql_query":
        return {"status": "ok", "columns": body.get("columns", []),
                "rows": row_dicts(body.get("columns"), list(body.get("rows") or [])),
                "rowCount": body.get("count", 0), "operation": body.get("operation"),
                "truncated": bool(body.get("truncated")), "executionMs": body.get("durationMs")}
    docs = extended_ids(list(body.get("documents") or []))
    return {"status": "ok", "data": docs, "results": docs, "count": body.get("count", len(docs)),
            "docs_returned": body.get("count", len(docs)), "error": "",
            "operation": body.get("operation"), "collection": body.get("collection"),
            "truncated": bool(body.get("truncated")), "executionMs": body.get("durationMs")}


def violation_shape(body: dict[str, Any]) -> dict[str, Any]:
    limits = body.get("limits") or {}
    return {"status": "ok", "fullscreenExits": body.get("fullscreenExits", 0),
            "copyPasteAttempts": body.get("copyPasteAttempts", 0),
            "lastFlaggedAt": epoch(body.get("lastFlaggedAt")) or 0, "blocked": bool(body.get("blocked")),
            "copyPasteLimit": limits.get("copyPasteAttempts", 3), "fullscreenLimit": limits.get("fullscreenExits", 5),
            "blockedReason": body.get("blockedReason") or ""}


def submit_body(body: dict[str, Any]) -> dict[str, Any]:
    """The classic submit body as a v1 submission."""
    selected = body.get("selectedOptions")
    if selected is None and body.get("selectedOption") is not None:
        selected = [body.get("selectedOption")]
    options = []
    for value in selected or []:
        try:
            options.append(int(value))
        except (TypeError, ValueError):
            continue
    truthy = (True, "true", "True", 1, "1")
    return {"questionId": str(body.get("questionId") or ""),
            "answer": {"selectedOptions": options, "code": str(body.get("code") or ""),
                       "language": str(body.get("language") or ""), "query": str(body.get("query") or "")},
            "autosave": body.get("isAutoSave") in truthy, "dryRun": body.get("dryRun") in truthy,
            "submissionKey": str(body.get("submissionKey") or "")[:100]}


# Reply translation (shared by JSON and NDJSON answers) -----------------------------------------
def classic_outcome(status: int, body: Any, shape, tag: str = "") -> tuple[int, Any]:
    """(status, classic body) for one v1 work answer."""
    if status == 202 and isinstance(body, dict) and body.get("job"):
        return 200, queued(body, tag)
    if 200 <= status < 300:
        return 200, shape(body or {})
    return error_outcome(status, body)


def error_outcome(status: int, body: Any) -> tuple[int, dict[str, Any]]:
    inner = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else {}
    code = inner.get("code") or "ERROR"
    details = inner.get("details") if isinstance(inner.get("details"), dict) else {}
    message = inner.get("message") or "Request failed"
    if code == "PARTICIPANT_REMOVED":
        return 403, {"status": "error", "error": "kicked", "message": kick_reason(details.get("reason")), "code": code}
    if code == "EXAM_NOT_LIVE":
        return 403, {"status": "error", "error": "Exam is not live", "code": code}
    if status == 422:
        status = 400
    return status, {**details, "status": "error", "error": old_text(status, code, message), "code": code}


def work_reply(reply: V1Reply, shape, tag: str = "") -> JSONResponse:
    status, body = classic_outcome(reply.status, reply.body, shape, tag)
    response = ClassicJSONResponse(body, status_code=status)
    retry_after = reply.headers.get("retry-after")
    if retry_after:
        response.headers["Retry-After"] = retry_after
    return response


async def classic_stream(chunks: AsyncIterator[bytes], shape, tag: str = "") -> AsyncIterator[bytes]:
    """v1 NDJSON (``{"type":"result","status","body"}``) -> classic (``{"type":"result","httpStatus","data"}``)."""
    buffer = b""

    def convert(line: bytes) -> bytes:
        try:
            message = json.loads(line)
        except ValueError:
            return line + b"\n"
        if not isinstance(message, dict) or message.get("type") != "result":
            return line + b"\n"
        status, body = classic_outcome(int(message.get("status") or 200), message.get("body"), shape, tag)
        return (json.dumps({"type": "result", "httpStatus": status, "data": body}, separators=(",", ":"),
                           sort_keys=True) + "\n").encode()

    async for chunk in chunks:
        buffer += chunk
        while b"\n" in buffer:
            line, buffer = buffer.split(b"\n", 1)
            if line.strip():
                yield convert(line)
    if buffer.strip():
        yield convert(buffer)


async def stream_ndjson(gateway: V1Gateway, path: str,
                        payload: dict[str, Any]) -> tuple[int, Any, AsyncIterator[bytes]]:
    """``V1Gateway.stream`` asking v1 for its NDJSON progress stream."""
    return await gateway.stream("POST", path, json_body=payload, headers={"accept": NDJSON})


async def work(request: Request, path: str, payload: dict[str, Any], shape, tag: str = "") -> Response:
    """A run or submission: plain JSON, or the progress stream when the browser asks for it."""
    gateway = V1Gateway(request)
    if NDJSON not in request.headers.get("accept", ""):
        return work_reply(await gateway.call("POST", path, json_body=payload), shape, tag)
    status, headers, chunks = await stream_ndjson(gateway, path, payload)
    if NDJSON not in headers.get("content-type", ""):
        raw = b"".join([chunk async for chunk in chunks])
        try:
            body = json.loads(raw) if raw else None
        except ValueError:
            body = None
        code, classic = classic_outcome(status, body, shape, tag)
        return ClassicJSONResponse(classic, status_code=code)
    return StreamingResponse(classic_stream(chunks, shape, tag), media_type=NDJSON,
                             headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


async def json_body(request: Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


async def all_removed(gateway: V1Gateway, room_id: str) -> V1Reply | list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cursor = None
    while True:
        reply = await gateway.call("GET", room_path(room_id, "/participants"),
                                   params={"state": "removed", "limit": ROSTER_PAGE, "cursor": cursor})
        if not reply.ok:
            return reply
        items.extend(reply.body.get("items", []))
        cursor = reply.body.get("nextCursor")
        if not cursor:
            return items


def multi_select_map(exam: dict[str, Any]) -> dict[str, bool]:
    return {q["id"]: bool((q.get("mcq") or {}).get("multiSelect")) for q in exam.get("questions", [])
            if q.get("type") == "mcq"}


async def question_type(gateway: V1Gateway, room_id: str, question_id: str, fallback: str) -> str:
    reply = await gateway.call("GET", room_path(room_id))
    if reply.ok:
        for question in reply.body.get("questions", []):
            if question.get("id") == question_id:
                return QUESTION_TYPES.get(question.get("type"), question.get("type"))
    return fallback


# Routes -----------------------------------------------------------------------------------------
def build_router() -> APIRouter:
    router = APIRouter(prefix="/api/exam/room/{room_id}", tags=["classic"])

    @router.post("/join")
    async def join(room_id: str, request: Request) -> JSONResponse:
        body = await json_body(request)
        name, roll_no, branch = (str(body.get(k) or "").strip() for k in ("name", "rollNo", "branch"))
        if not name or not roll_no or not branch:
            return plain_error("Name, Roll No, and Branch are required", 400)
        reply = await V1Gateway(request).call("POST", room_path(room_id, "/participants"), json_body={
            "name": name, "rollNo": roll_no, "branch": branch, "section": str(body.get("section") or "A").strip()})
        if not reply.ok:
            code = reply.error.get("code")
            if code == "ALREADY_SUBMITTED":
                return plain_error("already_submitted", 403, message=reply.error.get("message"))
            status, classic = error_outcome(reply.status, reply.body)
            return ClassicJSONResponse(classic, status_code=status)
        shaped, status = join_shape(reply.body)
        return classic_json(shaped, status)

    @router.get("/status")
    async def status(room_id: str, request: Request, studentId: str = "") -> JSONResponse:  # noqa: N803
        reply = await V1Gateway(request).call("GET", room_path(room_id, "/status"))
        if not reply.ok:
            return error(reply)
        return classic_json(status_shape(reply.body, studentId))

    @router.get("/kicked")
    async def kicked(room_id: str, request: Request) -> JSONResponse:
        gateway = V1Gateway(request)
        exam = await gateway.call("GET", room_path(room_id))
        if not exam.ok:
            return error(exam)
        if exam.body.get("role") != "mentor":   # the roster's public view is not the removed list
            return plain_error("Unauthorized", 403)
        found = await all_removed(gateway, room_id)
        if isinstance(found, V1Reply):
            return error(found)
        return classic_json({"status": "ok", "kicked": [kicked_entry(item) for item in found]})

    @router.get("/leaderboard")
    async def leaderboard(room_id: str, request: Request) -> JSONResponse:
        args = request.query_params
        try:
            limit = max(1, min(int(args.get("limit", 100)), 1000))
            offset = max(0, int(args.get("offset", 0) or 0))
        except ValueError:
            return plain_error("limit and offset must be numbers", 500)
        gateway = V1Gateway(request)
        board, status = await asyncio.gather(
            gateway.call("GET", room_path(room_id, "/leaderboard"), params={
                "limit": limit, "offset": offset, "sort": args.get("sort", "score"),
                "q": str(args.get("q") or "").strip(), "cursor": args.get("cursor")}),
            gateway.call("GET", room_path(room_id, "/status")))
        if not board.ok:
            status_code, classic = error_outcome(board.status, board.body)
            if board.error.get("code") == "VALIDATION_FAILED" and "cursor" in str(board.error.get("message", "")):
                status_code, classic["error"] = 400, "Invalid leaderboard cursor"
            return ClassicJSONResponse(classic, status_code=status_code)
        return classic_json(leaderboard_shape(board.body, status.body if status.ok else {}))

    @router.delete("/student/{student_id}")
    async def remove_student(room_id: str, student_id: str, request: Request,
                             keepInLeaderboard: str = "0") -> JSONResponse:  # noqa: N803
        reply = await V1Gateway(request).call(
            "DELETE", room_path(room_id, f"/participants/{quote(student_id, safe='')}"),
            params={"keepScore": "true" if keepInLeaderboard == "1" else "false"})
        if not reply.ok:
            return error(reply)
        return classic_json({"status": "ok", "studentId": student_id})

    @router.post("/student/{student_id}/finish")
    async def finish(room_id: str, student_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("POST", room_path(room_id, f"/participants/{quote(student_id, safe='')}/finish"))
        return classic_json({"status": "ok"}) if reply.ok else error(reply)

    @router.post("/student/{student_id}/reallow")
    async def reallow(room_id: str, student_id: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call(
            "POST", room_path(room_id, f"/participants/{quote(student_id, safe='')}/reinstate"))
        return classic_json({"status": "ok"}) if reply.ok else error(reply)

    @router.post("/student/{student_id}/self-kick")
    async def self_kick(room_id: str, student_id: str, request: Request) -> JSONResponse:
        body = await json_body(request)
        reason = str(body.get("reason") or "Terminated: Proctoring Rules Violation")[:200]
        reply = await V1Gateway(request).call(
            "POST", room_path(room_id, f"/participants/{quote(student_id, safe='')}/withdraw"),
            json_body={"reason": reason})
        return classic_json({"status": "ok"}) if reply.ok else error(reply)

    @router.get("/student/{student_id}/submissions")
    async def submissions(room_id: str, student_id: str, request: Request) -> JSONResponse:
        gateway = V1Gateway(request)
        history, exam = await asyncio.gather(
            gateway.call("GET", room_path(room_id, f"/participants/{quote(student_id, safe='')}/submissions")),
            gateway.call("GET", room_path(room_id)))
        if not history.ok:
            if history.status == 404 and history.error.get("code") == "PARTICIPANT_NOT_FOUND":
                if exam.ok and exam.body.get("role") == "mentor":
                    return classic_json({"status": "ok", "submissions": {}})   # nothing stored for that id
                # Another student's record (or none): the classic account check answered 403.
                text = ("This student record belongs to another account"
                        if request.query_params.get("isStudent") == "1" else "Unauthorized")
                return plain_error(text, 403)
            return error(history)
        return classic_json(submissions_shape(history.body, multi_select_map(exam.body) if exam.ok else {}))

    @router.post("/student/{student_id}/violation")
    async def violation(room_id: str, student_id: str, request: Request) -> JSONResponse:
        body = await json_body(request)
        kind = VIOLATION_TYPES.get(str(body.get("violationType") or ""))
        if kind is None:
            return plain_error("Unsupported proctoring violation", 400)
        reply = await V1Gateway(request).call(
            "POST", f"/proctoring/exams/{quote(room_id, safe='')}/participants/{quote(student_id, safe='')}/violations",
            json_body={"type": kind})
        return classic_json(violation_shape(reply.body)) if reply.ok else error(reply)

    @router.post("/submit")
    async def submit(room_id: str, request: Request) -> Response:
        body = await json_body(request)
        try:
            int(body.get("marks", 0) or 0)
        except (TypeError, ValueError):
            return plain_error("marks must be a number", 400)
        if not body.get("studentId") or not body.get("questionId"):
            return plain_error("studentId and questionId are required", 400)
        payload = submit_body(body)
        kind = str(body.get("type") or "query")
        if kind != "coding" and not payload["autosave"]:
            # The stored question decides how the answer is graded (and shaped).
            kind = await question_type(V1Gateway(request), room_id, payload["questionId"], kind)
        return await work(request, room_path(room_id, "/submissions"), payload, lambda b: submit_shape(b, kind),
                          "submit-coding" if kind == "coding" else "submit")

    @router.post("/run")
    async def run(room_id: str, request: Request) -> Response:
        body = await json_body(request)
        if not str(body.get("studentId") or ""):
            return plain_error("studentId is required", 400)
        stdins = body.get("stdins")
        if isinstance(stdins, list) and len(stdins) > 20:
            return plain_error("Too many execution inputs", 400)
        mode = "samples" if body.get("mode") == "samples" else "custom"
        payload: dict[str, Any] = {"questionId": str(body.get("questionId") or ""),
                                   "language": str(body.get("language") or "python"),
                                   "code": str(body.get("code") or ""), "mode": mode}
        if mode == "custom":
            payload["stdins"] = [str(s) for s in stdins] if isinstance(stdins, list) else [str(body.get("stdin") or "")]
        return await work(request, room_path(room_id, "/runs"), payload,
                          lambda b: run_shape(b, isinstance(stdins, list)),
                          "run-list" if isinstance(stdins, list) else "run-one")

    @router.post("/query")
    async def query(room_id: str, request: Request) -> JSONResponse:
        body = await json_body(request)
        dataset_ids = body.get("datasetIds") or ([body["datasetId"]] if body.get("datasetId") else [])
        text = str(body.get("query") or "").strip()
        if not dataset_ids or not text:
            return plain_error("datasetIds and query are required", 400)
        try:
            limit = max(1, min(int(body.get("limit", 100)), 1000))
        except (TypeError, ValueError):
            limit = 100
        is_sql = body.get("queryType") == "sql" or body.get("type") == "sql"
        reply = await V1Gateway(request).call("POST", room_path(room_id, "/queries"), json_body={
            "query": text, "kind": "sql_query" if is_sql else "mongo_query",
            "datasetIds": [str(d) for d in dataset_ids], "limit": limit})
        if not reply.ok and reply.status not in (202,):
            status_code, classic = error_outcome(reply.status, reply.body)
            if status_code == 400 and reply.error.get("code") in ("QUERY_FAILED", "INVALID_QUERY"):
                status_code = 200   # the old query job answered query errors with 200 {"status": "error"}
            return ClassicJSONResponse(classic, status_code=status_code)
        return work_reply(reply, query_shape, "query")

    @router.get("/media/{media_id}")
    async def media(room_id: str, media_id: str, request: Request) -> Response:
        status, headers, chunks = await V1Gateway(request).stream("GET", f"/media/{quote(media_id, safe='')}")
        if status != 200:
            raw = b"".join([chunk async for chunk in chunks])
            try:
                body = json.loads(raw) if raw else None
            except ValueError:
                body = None
            code, classic = error_outcome(status, body)
            if code >= 500:
                return plain_error("Unable to read media", 503)
            return ClassicJSONResponse({"status": "error", "error": classic["error"]}, status_code=code)
        passed = {name: headers[name] for name in ("content-length", "content-disposition", "cache-control", "etag",
                                                    "x-content-type-options") if name in headers}
        return StreamingResponse(chunks, media_type=headers.get("content-type", "application/octet-stream"),
                                 headers=passed)

    return router
