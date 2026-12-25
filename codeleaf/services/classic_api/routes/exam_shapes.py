"""Shapes shared by the classic exam route groups (mentor side and participant side).

Pure translations between the v1 exam API and the shapes the classic exam UI
(``web/js/features/exam.js``) reads and writes, plus the small response helpers
both groups need (classic error bodies, JSON-or-NDJSON work routes).

Stable API (the participant group imports these; keep the signatures):

* time and flags: :func:`epoch`, :func:`flag`
* questions: :func:`classic_question` (v1 mentor or student view -> classic),
  :func:`v1_question` (classic -> v1 ``QuestionIn``), :func:`v1_question_from_view`
  (v1 mentor view -> v1 ``QuestionIn``, for read-modify-write of the paper)
* exam: :func:`classic_meta`, :func:`classic_dataset`, :func:`classic_media`,
  :func:`classic_participant`, :func:`kicked_map`, :func:`classic_settings_in`
* work: :func:`classic_run_result`, :func:`classic_submission`, :func:`classic_leaderboard_row`,
  :func:`classic_job_pending`
* responses: :func:`read_body`, :func:`classic_failure`, :func:`classic_ok`, :func:`classic_work`
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from codeleaf.services.classic_api.gateway import ClassicJSONResponse, V1Gateway, V1Reply, relay_cookies

NDJSON = "application/x-ndjson"
LANGUAGES = ("python", "cpp", "c", "java", "javascript")
_LANGUAGE_ALIASES = {"c++": "cpp", "py": "python", "python3": "python", "js": "javascript", "node": "javascript"}
#: classic question type -> v1 type (the classic default type was "query").
V1_TYPES = {"mcq": "mcq", "coding": "coding", "query": "mongo_query", "sql": "sql_query"}
CLASSIC_TYPES = {v1: classic for classic, v1 in V1_TYPES.items()}


# Time and flags ------------------------------------------------------------------------------
def epoch(value: Any) -> int | None:
    """ISO-8601 (v1) -> epoch seconds (classic); None stays None."""
    if value in (None, ""):
        return None
    if isinstance(value, int | float):
        return int(value)
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return int(moment.timestamp())


def row_dicts(columns: Any, rows: list[Any]) -> list[Any]:
    """SQL rows as the classic API sent them: one object per row, keyed by column name."""
    if not columns:
        return rows
    return [dict(zip(columns, row)) if isinstance(row, list | tuple) else row for row in rows]


def extended_ids(rows: list[Any]) -> list[Any]:
    """Preview rows with ObjectId strings in ``_id`` written as extended JSON, as the classic API sent them."""
    out = []
    for row in rows:
        if isinstance(row, dict) and isinstance(row.get("_id"), str) and len(row["_id"]) == 24 \
                and all(c in "0123456789abcdef" for c in row["_id"]):
            row = {**row, "_id": {"$oid": row["_id"]}}
        out.append(row)
    return out


def flag(value: Any) -> str:
    """A classic stored flag: "1" or "0"."""
    return "1" if value in (True, 1, "1", "true", "True") else "0"


def _truthy(value: Any) -> bool:
    return value in (True, 1, "1", "true", "True")


def _number(value: Any) -> str:
    try:
        return str(int(float(value)))
    except (TypeError, ValueError):
        return str(value)


def _language(raw: Any) -> str | None:
    value = str(raw or "").strip().lower()
    value = _LANGUAGE_ALIASES.get(value, value)
    return value if value in LANGUAGES else None


# Questions -------------------------------------------------------------------------------------
def classic_media(ref: dict[str, Any], room_id: str) -> dict[str, Any]:
    """A v1 media reference as the classic media item (served by the classic media route)."""
    media_id = str(ref.get("id") or "")
    mime = str(ref.get("mimeType") or "")
    item = {"id": media_id, "url": f"/api/exam/room/{room_id}/media/{media_id}",
            "type": "video" if mime.startswith("video/") else "image", "mime": mime,
            "name": ref.get("name") or "media", "size": int(ref.get("size") or 0)}
    if ref.get("url") is None and "mimeType" not in ref:
        item.update({"mime": "", "name": "media"})   # the stored file is gone
    return item


def classic_question(view: dict[str, Any], room_id: str) -> dict[str, Any]:
    """A v1 question (mentor or student projection) in the classic paper shape.

    Every classic key is present with the defaults the classic editor gives a new
    question, so the editor renders a question loaded from the server exactly like
    one it created. Keys the student projection lacks (answers, hidden cases,
    editorial code) stay absent, as the classic student paper had them.
    """
    kind = CLASSIC_TYPES.get(view.get("type"), "query")
    question: dict[str, Any] = {
        "id": view.get("id"), "type": kind, "text": view.get("text") or "", "marks": _marks(view.get("marks")),
        "datasetIds": [], "datasetId": "", "answerFrozen": False, "answerDocCount": 0,
        "media": [classic_media(ref, room_id) for ref in view.get("media") or []],
        "options": [], "correctOption": None, "language": "sql" if kind == "sql" else "",
        "starterCode": "", "testCases": [],
    }
    if view.get("title"):
        question["title"] = view["title"]
    mentor_view = True
    mcq = view.get("mcq")
    if mcq is not None:
        question["options"] = list(mcq.get("options") or [])
        if mcq.get("multiSelect"):
            question["isMultiSelect"] = True
        if "correctOptions" in mcq:
            correct = list(mcq.get("correctOptions") or [])
            if mcq.get("multiSelect"):
                question["correctOptions"] = correct
            question["correctOption"] = correct[0] if correct else None
            if mcq.get("partialCredit"):
                question["partialGrading"] = True
        else:
            mentor_view = False
            question.pop("correctOption")
    coding = view.get("coding")
    if coding is not None:
        allowed = list(coding.get("allowedLanguages") or ["python"])
        language = coding.get("defaultLanguage") if coding.get("defaultLanguage") in allowed else allowed[0]
        templates = {lang: {key: tpl.get(key, "") for key in ("starterCode", "driverCode", "editorialCode")
                            if key in tpl}
                     for lang, tpl in (coding.get("templates") or {}).items()}
        if "testCases" in coding:
            cases = [{"input": c.get("input", ""), "expectedOutput": c.get("expectedOutput", ""),
                      "isSample": bool(c.get("isSample"))} for c in coding.get("testCases") or []]
        else:
            mentor_view = False
            cases = [{"input": c.get("input", ""), "expectedOutput": c.get("expectedOutput", ""), "isSample": True}
                     for c in coding.get("sampleCases") or []]
        question.update({"language": language, "allowedLanguages": allowed,
                         "templateType": coding.get("templateType") or "scratch", "templates": templates,
                         "starterCode": (templates.get(language) or {}).get("starterCode", ""), "testCases": cases})
        if mentor_view:
            question["expectedOutputMode"] = "editorial"
    query = view.get("query")
    if query is not None:
        dataset_ids = list(query.get("datasetIds") or [])
        question.update({"datasetIds": dataset_ids, "datasetId": dataset_ids[0] if dataset_ids else ""})
        if "expectedQuery" in query:
            key = query.get("answerKey") or {}
            question.update({"expectedQuery": query.get("expectedQuery") or "",
                             "answerFrozen": bool(key.get("frozen")), "answerDocCount": int(key.get("count") or 0)})
        if query.get("orderSensitive"):
            question["orderSensitive"] = True
    if mentor_view and "expectedQuery" not in question:
        question["expectedQuery"] = ""   # the classic editor gives every question this key
    return question


def _marks(value: Any) -> int | float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0
    return int(number) if number.is_integer() else number


def v1_question(question: dict[str, Any]) -> dict[str, Any]:
    """A classic question (as the classic editor saves it) as a v1 ``QuestionIn``."""
    kind = V1_TYPES.get(str(question.get("type") or "query"), "mongo_query")
    out: dict[str, Any] = {
        "id": str(question.get("id") or "") or None, "type": kind,
        "title": str(question.get("title") or ""), "text": str(question.get("text") or ""),
        "marks": _float(question.get("marks")),
        "mediaIds": [str(m.get("id")) for m in question.get("media") or [] if isinstance(m, dict) and m.get("id")],
    }
    if kind == "mcq":
        options = [str(o) if not isinstance(o, dict) else str(o.get("text") or "")
                   for o in question.get("options") or []]
        multi = _truthy(question.get("isMultiSelect"))
        correct = _indexes(question.get("correctOptions"))
        single = _indexes([question.get("correctOption")])
        if not multi:
            correct = single or correct[:1]
        out["mcq"] = {"options": options, "correctOptions": correct or single, "multiSelect": multi,
                      "partialCredit": _truthy(question.get("partialGrading"))}
    elif kind == "coding":
        allowed = [lang for lang in (_language(v) for v in question.get("allowedLanguages") or []) if lang]
        language = _language(question.get("language")) or (allowed[0] if allowed else "python")
        allowed = list(dict.fromkeys(allowed or [language]))
        templates: dict[str, dict[str, str]] = {}
        for raw, template in (question.get("templates") or {}).items():
            lang = _language(raw)
            if lang and isinstance(template, dict):
                templates[lang] = {"starterCode": str(template.get("starterCode") or ""),
                                   "driverCode": str(template.get("driverCode") or ""),
                                   "editorialCode": str(template.get("editorialCode") or "")}
        top = templates.setdefault(language, {"starterCode": "", "driverCode": "", "editorialCode": ""})
        if question.get("starterCode") and not top["starterCode"]:
            top["starterCode"] = str(question["starterCode"])
        if question.get("editorialCode") and not top["editorialCode"]:
            top["editorialCode"] = str(question["editorialCode"])
        out["coding"] = {
            "allowedLanguages": allowed, "templateType": str(question.get("templateType") or "scratch"),
            "templates": templates, "defaultLanguage": language,
            "testCases": [{"input": str(c.get("input") or ""), "expectedOutput": str(c.get("expectedOutput") or ""),
                           "isSample": _truthy(c.get("isSample"))}
                          for c in question.get("testCases") or [] if isinstance(c, dict)]}
    else:
        dataset_ids = [str(d) for d in question.get("datasetIds") or [] if d]
        if not dataset_ids and question.get("datasetId"):
            dataset_ids = [str(question["datasetId"])]
        out["query"] = {"datasetIds": dataset_ids, "expectedQuery": str(question.get("expectedQuery") or ""),
                        "orderSensitive": _truthy(question.get("orderSensitive"))}
    return out


def _float(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _indexes(values: Any) -> list[int]:
    found = []
    for value in values if isinstance(values, list) else []:
        try:
            found.append(int(value))
        except (TypeError, ValueError):
            continue
    return list(dict.fromkeys(found))


def v1_question_from_view(view: dict[str, Any]) -> dict[str, Any]:
    """A v1 mentor-view question back as a v1 ``QuestionIn`` (lossless)."""
    out: dict[str, Any] = {"id": view["id"], "type": view["type"], "title": view.get("title") or "",
                           "text": view.get("text") or "", "marks": view.get("marks", 0),
                           "mediaIds": [m["id"] for m in view.get("media") or []]}
    if view.get("mcq"):
        m = view["mcq"]
        out["mcq"] = {"options": m.get("options", []), "correctOptions": m.get("correctOptions", []),
                      "multiSelect": m.get("multiSelect", False), "partialCredit": m.get("partialCredit", False)}
    if view.get("coding"):
        c = view["coding"]
        out["coding"] = {"allowedLanguages": c.get("allowedLanguages", []), "templateType": c.get("templateType"),
                         "templates": c.get("templates", {}), "testCases": c.get("testCases", []),
                         "defaultLanguage": c.get("defaultLanguage")}
    if view.get("query"):
        q = view["query"]
        out["query"] = {"datasetIds": q.get("datasetIds", []), "expectedQuery": q.get("expectedQuery", ""),
                        "orderSensitive": q.get("orderSensitive", False)}
    return out


# Exam --------------------------------------------------------------------------------------------
def classic_meta(view: dict[str, Any]) -> dict[str, Any]:
    """The classic room ``meta`` hash (string values, as stored in Redis) from a v1 exam view."""
    settings = view.get("settings") or {}
    meta: dict[str, Any] = {
        "title": view.get("title") or "", "timed": flag(settings.get("timed")),
        "duration": _number(settings.get("durationMinutes", 60)), "status": view.get("status") or "waiting",
        "createdAt": str(epoch(view.get("createdAt")) or 0),
        "fullscreenMode": flag(settings.get("fullscreenRequired")),
        "blockCopyPaste": flag(settings.get("blockCopyPaste")),
        "maxFullscreenExits": _number(settings.get("maxFullscreenExits", 5)),
        "maxCopyPasteAttempts": _number(settings.get("maxCopyPasteAttempts", 3)),
        "paperVersion": str(view.get("paperVersion") or ""),   # same value and type as /status
        "revealHiddenFailures": flag(settings.get("revealHiddenFailures")),
        "serverTime": epoch(view.get("serverTime")) or int(datetime.now(UTC).timestamp()),
    }
    if view.get("mentorId"):
        meta["mentorId"] = view["mentorId"]
    for key in ("startedAt", "endedAt"):
        if view.get(key):
            meta[key] = str(epoch(view[key]))
    schedule = view.get("schedule")
    if schedule and schedule.get("startAt"):
        meta["scheduledStartAt"] = str(epoch(schedule["startAt"]))
        meta["scheduleReady"] = flag(schedule.get("confirmed"))
    return meta


def classic_dataset(view: dict[str, Any]) -> dict[str, Any]:
    return {"datasetId": view.get("datasetId"), "name": view.get("name", ""), "collection": view.get("collection", ""),
            "docCount": int(view.get("docCount") or 0)}


def classic_participant(view: dict[str, Any]) -> dict[str, Any]:
    """A v1 roster entry (mentor or public projection) as the classic participant record."""
    out = {"studentId": view.get("studentId"), "name": view.get("name", ""), "rollNo": view.get("rollNo", ""),
           "branch": view.get("branch", ""), "section": view.get("section", ""),
           "joinedAt": epoch(view.get("joinedAt")) or 0}
    if "finished" in view and "score" in view:   # the mentor projection
        if view.get("finished"):
            out["finished"] = True
            out["finishedAt"] = epoch(view.get("finishedAt")) or 0
        violations = view.get("violations") or {}
        out["fullscreenExits"] = int(violations.get("fullscreenExits") or 0)
        out["copyPasteAttempts"] = int(violations.get("copyPasteAttempts") or 0)
        for name in ("lastFlaggedAt", "lastFullscreenExitAt", "lastCopyPasteAt"):  # present once it happened
            if violations.get(name):
                out[name] = epoch(violations[name])
    return out


def kicked_map(participants: list[dict[str, Any]]) -> dict[str, str]:
    """``{studentId: reason}`` for removed students (v1 mentor roster entries)."""
    return {p["studentId"]: (p["removed"].get("reason") or "Removed by Mentor")
            for p in participants if isinstance(p.get("removed"), dict)}


#: classic settings key -> v1 settings key
_SETTING_KEYS = {"timed": "timed", "duration": "durationMinutes", "fullscreenMode": "fullscreenRequired",
                 "blockCopyPaste": "blockCopyPaste", "maxFullscreenExits": "maxFullscreenExits",
                 "maxCopyPasteAttempts": "maxCopyPasteAttempts", "revealHiddenFailures": "revealHiddenFailures"}
_FLAG_SETTINGS = {"timed", "fullscreenMode", "blockCopyPaste", "revealHiddenFailures"}


def classic_settings_in(settings: dict[str, Any]) -> dict[str, Any]:
    """Classic rule changes (``{"duration": 45, "timed": true, ...}``) as a v1 settings patch."""
    out: dict[str, Any] = {}
    for classic, v1 in _SETTING_KEYS.items():
        if classic not in settings:
            continue
        value = settings[classic]
        out[v1] = _truthy(value) if classic in _FLAG_SETTINGS else (None if value in (None, "") else value)
    return {key: value for key, value in out.items() if value is not None}


def classic_settings_out(sent: dict[str, Any], stored: dict[str, Any]) -> dict[str, str]:
    """The classic answer: the rules that were sent, with their stored values as strings."""
    out = {}
    for classic, v1 in _SETTING_KEYS.items():
        if classic in sent and v1 in stored:
            out[classic] = flag(stored[v1]) if classic in _FLAG_SETTINGS else _number(stored[v1])
    return out


# Work ------------------------------------------------------------------------------------------------
def classic_run_result(case: dict[str, Any] | None) -> dict[str, Any]:
    """A v1 sandbox case (``stdout, stderr, exitCode, ...``) as the classic run result."""
    case = case or {}
    stdout, stderr = str(case.get("stdout") or ""), str(case.get("stderr") or "")
    try:
        code = int(case.get("exitCode") if case.get("exitCode") is not None else (0 if case.get("ok") else 1))
    except (TypeError, ValueError):
        code = 1
    return {"stdout": stdout, "stderr": stderr, "code": code, "output": stdout if stdout else stderr}


def classic_submission(view: dict[str, Any]) -> dict[str, Any]:
    """A v1 submission record as the classic stored submission."""
    kind = CLASSIC_TYPES.get(view.get("questionType"), "query")
    answer, graded = view.get("answer") or {}, view.get("graded") or {}
    out: dict[str, Any] = {"type": kind, "score": graded.get("score", 0) if graded else 0,
                           "submittedAt": epoch(view.get("submittedAt") or view.get("draftSavedAt")) or 0}
    if not view.get("submittedAt"):
        out["isAutoSave"] = True
    if kind == "mcq":
        selected = list(answer.get("selectedOptions") or [])
        out["selectedOptions"] = selected
        out["selectedOption"] = selected[0] if selected else None
    elif kind == "coding":
        out.update({"code": answer.get("code", ""), "language": answer.get("language", ""),
                    "passedCount": graded.get("passed", 0) if graded else 0,
                    "totalCount": graded.get("total", 0) if graded else 0,
                    "allPassed": bool(graded and graded.get("total") and graded.get("passed") == graded.get("total"))})
    else:
        out["query"] = answer.get("query", "")
    if graded:
        out["correct"] = bool(graded.get("correct"))
    return out


def classic_leaderboard_row(row: dict[str, Any]) -> dict[str, Any]:
    violations = row.get("violations") or {}
    return {"studentId": row.get("studentId"), "name": row.get("name", "Unknown"), "rollNo": row.get("rollNo", "-"),
            "branch": row.get("branch", "-"), "totalScore": _marks(row.get("score", 0)),
            "answered": int(row.get("answered") or 0), "correct": int(row.get("correct") or 0),
            "lastSubmission": epoch(row.get("lastSubmissionAt")) or 0, "joinedAt": epoch(row.get("joinedAt")) or 0,
            "isBlocked": bool(row.get("removed")), "blockReason": row.get("removedReason") or "",
            "fullscreenExits": int(violations.get("fullscreenExits") or 0),
            "copyPasteAttempts": int(violations.get("copyPasteAttempts") or 0),
            "lastFlaggedAt": epoch(violations.get("lastFlaggedAt")) or 0}


#: Separates a v1 job id from the classic shape its result needs (``<id>~<tag>``).
JOB_TAG = "~"


def tag_job(job_id: Any, tag: str) -> Any:
    """The job id the classic UI follows: the v1 id plus how to shape its result
    (the classic ``/api/jobs/<id>`` answered each kind in its own route's shape)."""
    return f"{job_id}{JOB_TAG}{tag}" if job_id and tag else job_id


def split_job(job_id: str) -> tuple[str, str]:
    """(v1 job id, tag) for a classic job id."""
    v1_id, _, tag = str(job_id).partition(JOB_TAG)
    return v1_id, tag


def classic_job_pending(body: dict[str, Any], tag: str = "") -> dict[str, Any]:
    """A v1 202 ``{"job": {...}}`` as the classic queued answer the UI follows through /api/jobs."""
    job = body.get("job") or {}
    out = {"status": "queued", "job": job.get("state") or "queued", "jobId": tag_job(job.get("id"), tag)}
    if job.get("position") is not None:
        out["position"] = job["position"]
    return out


# Responses -------------------------------------------------------------------------------------------
async def read_body(request: Request) -> dict[str, Any]:
    """Like Flask's ``get_json(force=True, silent=True) or {}``."""
    try:
        data = json.loads(await request.body() or b"{}")
    except (ValueError, UnicodeDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def classic_ok(body: dict[str, Any], status: int = 200, *, reply: V1Reply | None = None) -> JSONResponse:
    response = ClassicJSONResponse({"status": "ok", **body}, status_code=status)
    return relay_cookies(reply, response) if reply is not None else response


#: v1 error code -> the classic API's text (``str(KeyError(...))`` kept its quotes).
OLD_TEXTS = {"NOT_EXAM_MENTOR": "Unauthorized", "QUESTION_NOT_FOUND": "'Question not found'",
             "PARTICIPANT_NOT_FOUND": "'Student not found'", "DATASET_NOT_FOUND": "'Dataset not found'",
             "NOT_A_PARTICIPANT": "This student record belongs to another account"}

#: v1 status -> classic status (the classic API answered validation and state errors with 400)
_STATUS = {422: 400, 409: 400, 413: 400}


def failure_body(status: int, error: dict[str, Any], messages: dict[str, str] | None = None) -> tuple[int, dict]:
    """(classic status, classic body) for a v1 error envelope's inner object."""
    code = str(error.get("code") or "")
    message = (messages or {}).get(code) or OLD_TEXTS.get(code) or error.get("message") or "Request failed"
    if status == 401:
        return 401, {"error": "Sign in to continue", "code": "AUTH_REQUIRED"}
    if code == "RATE_LIMITED":
        details = error.get("details") or {}
        return 429, {"status": "error", "code": "RATE_LIMITED", "error": message, "stderr": message,
                     "retryAfter": details.get("retryAfter")}
    if status == 404 and code in ("NOT_FOUND", "EXAM_NOT_FOUND") and "exam" in message.lower():
        message = (messages or {}).get("EXAM_NOT_FOUND", "'Room not found'")
    if code == "NOT_EXAM_MENTOR":
        message = (messages or {}).get(code, "Unauthorized")
    return _STATUS.get(status, status), {"status": "error", "error": message}


def classic_failure(reply: V1Reply, messages: dict[str, str] | None = None, **extra: Any) -> JSONResponse:
    if isinstance(reply.body, dict) and "error" in reply.body and not isinstance(reply.body["error"], dict):
        status, body = reply.status, {"status": "error", **reply.body}   # already classic
    else:
        status, body = failure_body(reply.status, reply.error, messages)
    response = ClassicJSONResponse({**body, **extra}, status_code=status)
    retry_after = reply.headers.get("retry-after")
    if retry_after:
        response.headers["Retry-After"] = retry_after
    return response


Shaper = Callable[[int, Any], tuple[int, dict[str, Any]]]


def work_outcome(status: int, body: Any, shape: Callable[[Any], dict[str, Any]],
                 messages: dict[str, str] | None = None, tag: str = "") -> tuple[int, dict[str, Any]]:
    """(classic status, classic body) for a v1 work answer: result, queued job, or error."""
    if status == 202 and isinstance(body, dict) and "job" in body:
        return 200, classic_job_pending(body, tag)
    if 200 <= status < 300:
        return shape(body)
    error = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else {}
    return failure_body(status, error, messages)


async def classic_work(request: Request, path: str, payload: dict[str, Any],
                       shape: Callable[[Any], tuple[int, dict[str, Any]]],
                       messages: dict[str, str] | None = None, tag: str = "") -> Response:
    """POST a v1 work route; answer as classic JSON, or as the classic NDJSON progress stream
    (``{"type":"result","httpStatus":..,"data":..}``) when the browser asked for one."""
    gateway = V1Gateway(request)
    if NDJSON not in (request.headers.get("accept") or ""):
        reply = await gateway.call("POST", path, json_body=payload)
        status, body = work_outcome(reply.status, reply.body, shape, messages, tag)
        return ClassicJSONResponse(body, status_code=status)

    status, headers, chunks = await gateway.stream("POST", path, json_body=payload, headers={"accept": NDJSON})

    async def lines() -> AsyncIterator[bytes]:
        yield _line({"type": "progress", "percent": 2, "label": "Request received by the CodeLeaf server",
                     "stage": "queued"})
        if NDJSON not in headers.get("content-type", ""):
            raw = b"".join([chunk async for chunk in chunks])
            try:
                body = json.loads(raw or b"null")
            except ValueError:
                body = None
            code, data = work_outcome(status, body, shape, messages, tag)
            yield _line({"type": "result", "httpStatus": code, "data": data})
            return
        buffer = b""
        async for chunk in chunks:
            buffer += chunk
            while b"\n" in buffer:
                raw, buffer = buffer.split(b"\n", 1)
                translated = _translate_line(raw, shape, messages, tag)
                if translated is not None:
                    yield translated
        if buffer.strip():
            translated = _translate_line(buffer, shape, messages, tag)
            if translated is not None:
                yield translated

    return StreamingResponse(lines(), media_type=NDJSON,
                             headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


def _line(item: dict[str, Any]) -> bytes:
    return (json.dumps(item, separators=(",", ":")) + "\n").encode()


def _translate_line(raw: bytes, shape: Callable[[Any], tuple[int, dict[str, Any]]],
                    messages: dict[str, str] | None, tag: str = "") -> bytes | None:
    if not raw.strip():
        return None
    try:
        item = json.loads(raw)
    except ValueError:
        return None
    if item.get("type") == "result":
        code, data = work_outcome(int(item.get("status") or 200), item.get("body"), shape, messages, tag)
        return _line({"type": "result", "httpStatus": code, "data": data})
    return raw + b"\n"
