"""Classic workspace routes: program runs, MongoDB and SQL queries, sample documents, jobs.

| classic route                 | v1 route(s)                                              |
|-------------------------------|----------------------------------------------------------|
| POST /api/sandbox/run         | POST /executions (JSON, or NDJSON progress on request)   |
| POST /api/sandbox/warmup      | POST /executions/warmup                                  |
| GET  /api/sandbox/health      | GET  /executions/health                                  |
| GET  /api/jobs/{job_id}       | GET  /jobs/{job_id}                                      |
| POST /api/query               | POST /mongo/queries?format=extended (JSON or NDJSON)     |
| GET  /api/sample/{collection} | GET  /mongo/collections/{name}/sample?format=extended    |
| POST /api/sql/run             | POST /sql/queries (JSON or NDJSON)                       |
| GET  /api/sql/tables          | GET  /sql/tables                                         |

The classic API answered failed queries and programs with HTTP 200 and
``{"status": "error", ...}``; v1 uses 4xx envelopes, so those are folded back.
A run that waits in the queue answers ``{"status": "queued", "jobId"}`` and the
browser follows it through ``/api/jobs/{id}``.

Not ported: ``/api/files*`` (the old server-disk query files). The classic UI
never calls them and v1 has no equivalent (files live in the browser).
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from codeleaf.services.classic_api.gateway import (
    ClassicJSONResponse,
    V1Gateway,
    V1Reply,
    classic_error,
    classic_json,
    classic_stream,
    wants_ndjson,
)
from codeleaf.services.classic_api.routes.exam_rooms import exam_job_answer
from codeleaf.services.classic_api.routes.exam_shapes import is_superseded, limit_facts, queue_place, split_job

SAMPLE_PAGE = 50            # v1 sample page size; the classic route allowed up to 100
MAX_SAMPLE = 100
MAX_QUERY_RESULTS = 1000
LIST_OPERATIONS = {"find", "aggregate", "distinct"}
HEALTH_LANGUAGES = ("python", "c", "cpp", "java")
RUN_LABEL = "running code"
QUERY_LABEL = "running queries"


# Shaping (pure) -----------------------------------------------------------------------
def rate_limit_body(error: dict[str, Any], label: str) -> tuple[dict[str, Any], int]:
    facts = limit_facts(error)
    wait = max(1, math.ceil(float(facts.get("retryAfter") or 1)))
    message = f"You're {label} too fast. Please wait {wait} second{'s' if wait != 1 else ''} and try again."
    body = {"status": "error", "code": "RATE_LIMITED", "error": message, "stderr": message, **facts,
            "retryAfter": wait}
    return body, wait


def run_result(body: dict[str, Any]) -> dict[str, Any]:
    """A v1 run report -> the classic run result (every finished run is ``status: ok`` with an exit code)."""
    engine = body.get("engine") or ""
    stderr, output = body.get("stderr", ""), body.get("output", "")
    if body.get("status") == "unavailable":
        engine = "unavailable"
        stderr, output = classic_unavailable(stderr), classic_unavailable(output)
    elif engine and engine != "quickjs":
        engine = "codeleaf-vercel"
    return {"status": "ok", "stdout": body.get("stdout", ""), "stderr": stderr,
            "code": int(body.get("exitCode", 0) or 0), "output": output, "engine": engine}


_UNAVAILABLE = re.compile(r"^[\w+#]+ code could not be run right now \((?P<reason>.+)\)\. Please try again shortly\.$",
                          re.DOTALL)


def classic_unavailable(text: str) -> str:
    """v1's "Python code could not be run right now (reason)." in the classic wording (same cause)."""
    match = _UNAVAILABLE.match(text or "")
    if not match:
        return text
    return f"This program could not be run: built-in runtime unavailable: {match['reason']}. Please try again shortly."


def is_run_report(body: Any) -> bool:
    return isinstance(body, dict) and {"exitCode", "engine", "stdout"} <= set(body)


def queued(body: dict[str, Any]) -> dict[str, Any]:
    job = body.get("job") or {}
    answer = {"status": "queued", "job": job.get("state", "queued"), "jobId": job.get("id")}
    if job.get("state") != "running":
        answer.update({"position": 0, **queue_place(job)})
    return answer


def run_answer(status: int, body: Any, language: str) -> tuple[int, dict[str, Any], dict[str, str]]:
    """(status, classic body, extra headers) for a v1 answer to ``POST /executions``."""
    if status == 200 and isinstance(body, dict):
        return 200, run_result(body), {}
    if status == 202 and isinstance(body, dict):
        return 200, queued(body), {}
    error = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else {}
    code = error.get("code") or "ERROR"
    message = error.get("message") or "Execution error"
    if status == 429 and code == "RATE_LIMITED":
        limited, wait = rate_limit_body(error, RUN_LABEL)
        return 429, limited, {"Retry-After": str(wait)}
    if code == "VALIDATION_FAILED" and message.startswith("Unsupported language"):
        text = f"Unsupported language: {language}"
        return 200, {"status": "ok", "stdout": "", "stderr": text, "code": 1, "output": text, "engine": ""}, {}
    http = 503 if code.startswith("EXECUTION_") else status
    return http, {"status": "error", "error": message, "stderr": message, "code": code}, {}


def query_result(body: dict[str, Any], raw_query: str) -> dict[str, Any]:
    documents = body.get("documents") or []
    operation = body.get("operation", "")
    if operation in LIST_OPERATIONS:
        data: Any = documents
        returned = len(documents)
        status = "ok" if documents else "empty"
    else:
        data = documents[0] if documents else None
        returned = 1 if isinstance(data, dict) else 0
        status = "empty" if data is None else "ok"
    return {"status": status, "data": data, "docs_returned": returned, "error": "", "traceback_str": "",
            "raw_query": raw_query, "translated_query": body.get("translated", ""), "translation_method": "parser",
            "timing_ms": float(body.get("durationMs", 0) or 0), "truncated": bool(body.get("truncated"))}


def query_error(message: str, raw_query: str) -> dict[str, Any]:
    return {"status": "error", "data": None, "docs_returned": 0, "error": message, "traceback_str": "",
            "raw_query": raw_query, "translated_query": "", "translation_method": "", "timing_ms": 0.0,
            "truncated": False}


def sql_result(body: dict[str, Any], *, sent_tables: bool) -> dict[str, Any]:
    columns = list(body.get("columns") or [])
    rows = [dict(zip(columns, row, strict=False)) for row in body.get("rows") or []]
    operation = body.get("operation", "select")
    if operation == "script":  # the classic API named a script after its last statement
        operation = body.get("lastOperation") or "select"
    answer = {"status": "ok", "columns": columns, "rows": rows, "rowCount": len(rows),
              "duration": round(float(body.get("durationMs", 0) or 0), 2), "operation": operation,
              "affectedRows": int(body.get("affectedRows", 0) or 0)}
    # Like the classic API: the new sandbox state comes back after a change, or when the browser sent its own.
    if body.get("tables") is not None and (sent_tables or operation != "select" or answer["affectedRows"]):
        answer["tables"] = body["tables"]
    return answer


def sql_tables(body: dict[str, Any]) -> dict[str, Any]:
    return {"status": "ok", "tables": [{"name": t["name"], "rowCount": t.get("rowCount", 0),
                                        "columns": sorted(c["name"] for c in t.get("columns", []))}
                                       for t in body.get("items", [])]}


# v1 wording -> the classic wording, where the cause is the same.
SQL_BLOCKED_MESSAGE = "This SQL operation is not allowed in the sandbox"
SQL_START_MESSAGE = "Supported SQL starts with SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, or WITH"
MONGO_UNSUPPORTED_PREFIX = "Not supported by the playground: "
_LOCATION = re.compile(r" \(line \d+, column \d+\)$")


def classic_sql_error(message: str) -> str:
    if message.endswith(" is not allowed in the sandbox"):
        return SQL_BLOCKED_MESSAGE
    if message.startswith("Supported SQL starts with"):
        return SQL_START_MESSAGE
    return message


def classic_query_error(message: str) -> str:
    """The classic API showed the database engine's own message for an operator it refused."""
    if message.startswith(MONGO_UNSUPPORTED_PREFIX):
        return _LOCATION.sub("", message[len(MONGO_UNSUPPORTED_PREFIX):])
    if message.startswith("unknown operator: "):  # the classic cursor reported it while iterating
        return "Cursor error: " + _LOCATION.sub("", message)
    return message


Answer = tuple[int, dict[str, Any], dict[str, str]]     # status, classic body, extra headers


def _query_refusal(status: int, body: Any, failed: Callable[[str], dict[str, Any]], default: str) -> Answer:
    """A v1 error for a query: too fast (429), a query mistake (200 with ``status: error``) or a server error."""
    error = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else {}
    if status == 429 and error.get("code") == "RATE_LIMITED":
        limited, wait = rate_limit_body(error, QUERY_LABEL)
        return 429, limited, {"Retry-After": str(wait)}
    if 400 <= status < 500:
        return 200, failed(error.get("message") or default), {}
    details = error.get("details") if isinstance(error.get("details"), dict) else {}
    return status, {**details, "error": error.get("message") or "Request failed",
                    "code": error.get("code") or "ERROR", "status": "error"}, {}


def query_answer(status: int, body: Any, raw_query: str) -> Answer:
    """A v1 answer to ``POST /mongo/queries`` in the classic shape."""
    if 200 <= status < 300:
        return 200, query_result(body, raw_query), {}
    return _query_refusal(status, body, lambda message: query_error(classic_query_error(message), raw_query),
                          "Query failed")


def sql_answer(status: int, body: Any, *, sent_tables: bool) -> Answer:
    """A v1 answer to ``POST /sql/queries`` in the classic shape."""
    if 200 <= status < 300:
        return 200, sql_result(body, sent_tables=sent_tables), {}
    return _query_refusal(status, body, lambda message: {"status": "error", "error": classic_sql_error(message),
                                                         "duration": 0.0}, "SQL execution failed")


def health_report(body: dict[str, Any]) -> dict[str, Any]:
    report = {"status": body.get("status", "degraded"), "languages": body.get("languages", {}),
              "javaSandbox": body.get("javaSandbox"), "environment": {}, "totalMs": body.get("totalMs", 0)}
    if body.get("cached"):
        report["cached"] = True
    return report


def _int(value: Any, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(int(value), high))
    except (TypeError, ValueError):
        return default


async def _json_body(request: Request) -> dict[str, Any]:
    try:
        body = json.loads(await request.body() or b"{}")
    except (ValueError, UnicodeDecodeError):
        return {}
    return body if isinstance(body, dict) else {}


def _answer(status: int, body: dict[str, Any], headers: dict[str, str] | None = None) -> JSONResponse:
    response = ClassicJSONResponse(body, status_code=status)
    for name, value in (headers or {}).items():
        response.headers[name] = value
    return response


def _limited(reply: V1Reply, label: str) -> JSONResponse | None:
    if reply.status == 429 and reply.error.get("code") == "RATE_LIMITED":
        body, wait = rate_limit_body(reply.error, label)
        return _answer(429, body, {"Retry-After": str(wait)})
    return None


def build_router() -> APIRouter:
    router = APIRouter(prefix="/api", tags=["classic"])

    # Program runs ---------------------------------------------------------------------
    @router.post("/sandbox/run")
    async def sandbox_run(request: Request) -> Response:
        body = await _json_body(request)
        language = str(body.get("language", "python")).strip().lower()
        payload = {"language": language or "python", "source": str(body.get("code") or ""),
                   "stdin": str(body.get("stdin") or ""), "filename": str(body.get("filename") or "")}
        gateway = V1Gateway(request)
        if wants_ndjson(request):
            return classic_stream(gateway, "/executions", payload,
                                  lambda status, reply: run_answer(status, reply, language)[:2])
        reply = await gateway.call("POST", "/executions", json_body=payload)
        status, answer, extra = run_answer(reply.status, reply.body, language)
        return _answer(status, answer, extra)

    @router.post("/sandbox/warmup")
    async def sandbox_warmup(request: Request) -> JSONResponse:
        """The browser asks when someone starts writing a program, and never shows the answer."""
        language = str((await _json_body(request)).get("language") or "").strip().lower()
        reply = await V1Gateway(request).call("POST", "/executions/warmup", json_body={"language": language})
        return classic_json({"status": "ok", "ready": bool(reply.ok and reply.body.get("ready"))})

    @router.get("/sandbox/health")
    async def sandbox_health(request: Request) -> JSONResponse:
        wanted = [lang for lang in (request.query_params.get("lang") or ",".join(HEALTH_LANGUAGES)).split(",")
                  if lang in HEALTH_LANGUAGES]
        if not wanted:
            return classic_json({"javaSandbox": None, "status": "ok", "languages": {}, "environment": {},
                                 "totalMs": 0})
        reply = await V1Gateway(request).call("GET", "/executions/health", params={
            "lang": ",".join(wanted), "wait": "1" if request.query_params.get("wait") == "1" else None})
        if reply.status == 429:
            return _answer(429, {"status": "busy", "error": "Another health check is running"})
        if not reply.ok:
            return classic_error(reply, status="error")
        return classic_json(health_report(reply.body))

    @router.get("/jobs/{job_id}")
    async def job_status(job_id: str, request: Request) -> JSONResponse:
        v1_id, _ = split_job(job_id)
        reply = await V1Gateway(request).call("GET", f"/jobs/{quote(v1_id, safe='')}")
        exam_answer = exam_job_answer(job_id, reply.status, reply.body)   # exam jobs: their route's shape
        if exam_answer is not None and reply.status != 429 and reply.status != 503:
            return _answer(exam_answer[0], exam_answer[1])
        if reply.status == 200:
            body = run_result(reply.body) if is_run_report(reply.body) else (
                dict(reply.body) if isinstance(reply.body, dict) else {"result": reply.body})
            body.setdefault("status", "ok")
            return classic_json({**body, "job": "done", "jobId": job_id})
        if reply.status == 202 and isinstance(reply.body, dict):
            return classic_json(queued(reply.body))
        if reply.status == 404:
            return _answer(404, {"status": "error", "error": "Job not found"})
        if is_superseded(reply.status, reply.body):
            return classic_json({"status": "superseded", "job": "superseded", "jobId": job_id,
                                 "supersededBy": None})
        limited = _limited(reply, RUN_LABEL)
        if limited is not None:
            return limited
        if reply.status == 503:
            return _answer(503, {"status": "error", "error": "Queue unavailable, please retry"})
        return _answer(reply.status, {"status": "error", "job": "failed", "jobId": job_id,
                                      "error": reply.error.get("message") or "The job failed"})

    # MongoDB ----------------------------------------------------------------------------
    @router.post("/query")
    async def query(request: Request) -> Response:
        body = await _json_body(request)
        raw_query = str(body.get("query") or "").strip()
        if not raw_query:
            return _answer(400, {"status": "error", "error": "Empty query"})
        custom = body.get("custom_collections")
        collections = {str(name): [doc for doc in docs if isinstance(doc, dict)]
                       for name, docs in (custom.items() if isinstance(custom, dict) else [])
                       if name and isinstance(docs, list)}
        payload: dict[str, Any] = {"query": raw_query, "limit": _int(body.get("limit", 100), 100, 1, MAX_QUERY_RESULTS)}
        if collections:
            payload["collections"] = collections
        gateway, params = V1Gateway(request), {"format": "extended"}
        if wants_ndjson(request):
            return classic_stream(gateway, "/mongo/queries", payload,
                                  lambda status, reply: query_answer(status, reply, raw_query)[:2], params=params)
        reply = await gateway.call("POST", "/mongo/queries", json_body=payload, params=params)
        return _answer(*query_answer(reply.status, reply.body, raw_query))

    @router.get("/sample/{collection}")
    async def sample(collection: str, request: Request) -> JSONResponse:
        limit = _int(request.query_params.get("limit", 5), 5, 1, MAX_SAMPLE)
        gateway = V1Gateway(request)
        path = f"/mongo/collections/{quote(collection, safe='')}/sample"
        documents: list[Any] = []
        while len(documents) < limit:
            size = min(SAMPLE_PAGE, limit - len(documents))
            reply = await gateway.call("GET", path, params={"limit": size, "offset": len(documents),
                                                            "format": "extended"})
            if reply.status == 404:
                return _answer(404, {"error": f"Collection '{collection}' not found"})
            if not reply.ok:
                return classic_error(reply)
            page = reply.body.get("documents", [])
            documents.extend(page)
            if len(page) < size:
                break
        return classic_json({"collection": collection, "documents": documents})

    # SQL --------------------------------------------------------------------------------
    @router.post("/sql/run")
    async def sql_run(request: Request) -> Response:
        body = await _json_body(request)
        script = str(body.get("query") or "")
        if not script.strip():
            return classic_json({"status": "error", "error": "SQL query is required", "duration": 0.0})
        tables = body.get("tables")
        payload: dict[str, Any] = {"query": script, "limit": _int(body.get("limit", 500), 500, 1, 1000)}
        if isinstance(tables, dict):
            payload["tables"] = tables
        gateway, sent_tables = V1Gateway(request), isinstance(tables, dict)
        if wants_ndjson(request):
            return classic_stream(gateway, "/sql/queries", payload,
                                  lambda status, reply: sql_answer(status, reply, sent_tables=sent_tables)[:2])
        reply = await gateway.call("POST", "/sql/queries", json_body=payload)
        return _answer(*sql_answer(reply.status, reply.body, sent_tables=sent_tables))

    @router.get("/sql/tables")
    async def tables(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", "/sql/tables")
        if not reply.ok:
            return classic_error(reply, status="error")
        return classic_json(sql_tables(reply.body))

    return router
