"""What each queued job kind does.

A handler receives only the job's stored payload (it may run in another
user's request, on another instance), so it never touches the Flask request.
It returns the response body the original route would have returned; a
``_httpStatus`` key carries a non-200 status. ``JobRejected`` marks failures
that must not be retried (bad input, exam closed, removed student).
"""

from __future__ import annotations

from services.execution.mongo_queue import JobRejected, handler


def _language(value) -> str:
    return str(value or "python").strip().lower()


# ── Workspace ────────────────────────────────────────────────────────────────

@handler("playground_code")
def playground_code(p: dict) -> dict:
    language = _language(p.get("language"))
    code, stdin, filename = p.get("code", ""), p.get("stdin", ""), p.get("filename", "")
    if language in {"javascript", "js"}:
        from services.compiler.javascript_service import JavaScriptService
        res = JavaScriptService.run_code(code, stdin)
    else:
        from services.compiler.compiler_service import CompilerService
        res = CompilerService.run_code(language, code, stdin, filename, language == "java")
    if res.get("status") == "error" and str(res.get("code", "")).startswith("EXECUTION_"):
        return {**res, "_httpStatus": 503}
    try:
        code_val = int(res.get("code", 0))
    except (TypeError, ValueError):
        code_val = 0
    if language == "java" and code_val != 0 and "Java filename/class mismatch" in str(res.get("stderr", "")):
        return {"status": "error", "error": res.get("stderr", ""), "stderr": res.get("stderr", ""), "code": code_val, "_httpStatus": 400}
    return {
        "status": "ok",
        "stdout": res.get("stdout", ""),
        "stderr": res.get("stderr", ""),
        "code": code_val,
        "output": res.get("output", ""),
        "engine": res.get("engine", "quickjs" if language in {"javascript", "js"} else ""),
    }


@handler("playground_mongodb")
def playground_mongodb(p: dict) -> dict:
    from api.routes.database_routes import _create_temp_db
    from core.web_executor import execute as web_execute

    query, limit = p.get("query", ""), int(p.get("limit") or 100)
    custom = p.get("custom_collections") or {}
    db = _create_temp_db(query, custom) if custom else None
    return web_execute(query, max_results=limit, db=db).to_dict() if db is not None else web_execute(query, max_results=limit).to_dict()


@handler("playground_sql")
def playground_sql(p: dict) -> dict:
    from services.sql.sql_service import SqlService
    return SqlService.execute_query(p.get("query", ""), p.get("limit", 500), p.get("tables"))


# ── Exam ─────────────────────────────────────────────────────────────────────

def _submission_service():
    from services.submission.submission_service import SubmissionService
    return SubmissionService


@handler("exam_run")
def exam_run(p: dict) -> dict:
    svc = _submission_service()
    room_id, question_id = p["roomId"], p.get("questionId")
    language, code = _language(p.get("language")), p.get("code", "")
    if p.get("mode") == "samples":
        try:
            return {"status": "ok", **svc.run_sample_cases(room_id, question_id, language, code)}
        except KeyError as exc:
            raise JobRejected(str(exc).strip("'\""), http_status=404)
    stdins = p.get("stdins")
    if isinstance(stdins, list):
        return {"status": "ok", "results": svc.run_code(room_id, question_id, language, code, stdins)}
    results = svc.run_code(room_id, question_id, language, code, p.get("stdin", ""))
    res = results[0] if results else {"stdout": "", "stderr": "Execution returned no result", "code": 1, "output": ""}
    return {"status": "ok", "stdout": res["stdout"], "stderr": res["stderr"], "code": res["code"], "output": res["output"]}


@handler("exam_verify")
def exam_verify(p: dict) -> dict:
    try:
        result = _submission_service().verify_custom_input(
            p["roomId"], p["questionId"], _language(p.get("language")), p.get("code", ""), p.get("stdin", ""))
    except KeyError as exc:
        raise JobRejected(str(exc).strip("'\""), http_status=404)
    except ValueError as exc:
        raise JobRejected(str(exc), http_status=400)
    return {"status": "ok", "results": [result["student"]], "verdict": result["verdict"],
            "expectedOutput": result["expectedOutput"], "executionOrigin": "remote"}


@handler("exam_query")
def exam_query(p: dict) -> dict:
    room_id, dataset_ids, query, limit = p["roomId"], p.get("datasetIds") or [], p.get("query", ""), int(p.get("limit") or 100)
    if p.get("sql"):
        from services.sql.sql_service import SqlService
        return SqlService.execute_room_query(room_id, dataset_ids, query, limit=limit)
    return _submission_service().execute_room_query(room_id, dataset_ids, query, max_results=limit)


@handler("exam_generate")
def exam_generate(p: dict) -> dict:
    try:
        outputs = _submission_service().generate_test_cases(
            _language(p.get("language")), p.get("code", ""), p.get("inputs") or [],
            p.get("templateType", "scratch"), p.get("driverCode", ""))
    except ValueError as exc:
        raise JobRejected(str(exc), http_status=400)
    return {"status": "ok", "outputs": outputs}


def submission_response(res: dict, q_type: str) -> dict:
    """The body a student gets for a graded (or dry-run) answer."""
    out = {"status": "ok", "score": res["score"], "maxMarks": res["maxMarks"], "correct": res.get("correct", False)}
    if res.get("autoSaved"):
        return {"status": "ok", "score": res["score"], "maxMarks": res["maxMarks"], "autoSaved": True}
    if res.get("dryRun"):
        out["dryRun"] = True
    if q_type == "coding":
        for key in ("passedCount", "totalCount", "cases", "verdict", "error", "runtimeMs"):
            if key in res:
                out[key] = res[key]
    return out


@handler("exam_submit")
def exam_submit(p: dict) -> dict:
    svc = _submission_service()
    q_type = p.get("type") or "coding"
    try:
        res = svc.submit_answer(p["roomId"], p["studentId"], p["questionId"], q_type,
                                int(p.get("marks") or 0), dict(p.get("body") or {}), queued=True)
    except PermissionError as exc:
        message = str(exc)
        if message.startswith("kicked:"):
            raise JobRejected(message[7:] or "Removed by Mentor", kind="kicked", http_status=403)
        raise JobRejected(message, kind="forbidden", http_status=403)
    except KeyError as exc:
        raise JobRejected(str(exc).strip("'\""), http_status=404)
    except ValueError as exc:
        raise JobRejected(str(exc), http_status=400)
    return submission_response(res, q_type)
