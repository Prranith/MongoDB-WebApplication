"""The classic workspace routes (runs, queries, samples, jobs) answer in the original shapes."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from codeleaf.app.testing import Harness
from codeleaf.services.classic_api.routes.exam_participants import error_outcome
from codeleaf.services.classic_api.routes.exam_shapes import failure_body
from codeleaf.services.classic_api.routes.workspace import queued, rate_limit_body, run_answer

SERVICES = ["jobs", "execution", "datasets", "mongo_playground", "sql_playground", "analytics", "classic_api"]


@pytest.fixture
def client(tmp_path: Path):
    env = {"CODELEAF_RUNTIME_DIR": str(tmp_path / "runtimes"), "CODELEAF_RUNTIME_CACHE": str(tmp_path / "cache")}
    return Harness(SERVICES, env=env).anonymous()


# Mongo --------------------------------------------------------------------------------
def test_sample_uses_extended_json_and_pages_past_fifty(client) -> None:
    body = client.get("/api/sample/users", params={"limit": 100}).json()
    assert body["collection"] == "users" and len(body["documents"]) == 100
    first = body["documents"][0]
    assert first["_id"] == {"$oid": "603f7e1b9b1d8c2b4c8a0005"}
    assert first["membership"]["joinDate"] == {"$date": "2021-06-14T10:20:00Z"}
    assert len({doc["_id"]["$oid"] for doc in body["documents"]}) == 100
    assert len(client.get("/api/sample/users").json()["documents"]) == 5


def test_sample_of_unknown_collection_is_404(client) -> None:
    response = client.get("/api/sample/nope")
    assert response.status_code == 404 and response.json() == {"error": "Collection 'nope' not found"}


def test_find_and_aggregate(client) -> None:
    body = client.post("/api/query", json={"query": "db.users.find({}).limit(1)", "limit": 5}).json()
    assert body["status"] == "ok" and body["docs_returned"] == 1 and body["error"] == ""
    assert body["data"][0]["_id"] == {"$oid": "603f7e1b9b1d8c2b4c8a0005"}
    assert set(body) == {"data", "docs_returned", "error", "raw_query", "status", "timing_ms", "traceback_str",
                         "translated_query", "translation_method", "truncated"}
    agg = client.post("/api/query", json={"query": "db.users.aggregate([{$group:{_id:null,n:{$sum:1}}}])"}).json()
    assert agg["data"] == [{"_id": None, "n": 132}]


def test_single_value_operations_and_empty_results(client) -> None:
    count = client.post("/api/query", json={"query": "db.users.countDocuments({})"}).json()
    assert count["data"] == 132 and count["docs_returned"] == 0 and count["status"] == "ok"
    one = client.post("/api/query", json={"query": "db.users.findOne({})"}).json()
    assert one["data"]["userId"] == "usr_1005" and one["docs_returned"] == 1
    empty = client.post("/api/query", json={"query": "db.users.find({zz: 1})"}).json()
    assert empty["status"] == "empty" and empty["data"] == []
    none = client.post("/api/query", json={"query": "db.users.findOne({zz: 1})"}).json()
    assert none["status"] == "empty" and none["data"] is None


def test_query_errors_are_200_with_status_error(client) -> None:
    response = client.post("/api/query", json={"query": "db.users.find({$where: '1'})"})
    body = response.json()
    assert response.status_code == 200 and body["status"] == "error" and body["data"] is None
    assert "$where is not allowed" in body["error"] and "line 1, column" in body["error"]
    syntax = client.post("/api/query", json={"query": "db.users.find({a:)"}).json()
    assert syntax["status"] == "error" and "(line 1, column 18)" in syntax["error"]
    empty = client.post("/api/query", json={"query": "  "})
    assert empty.status_code == 400 and empty.json() == {"error": "Empty query", "status": "error"}


def test_custom_collections_are_used(client) -> None:
    body = client.post("/api/query", json={"query": "db.mine.find({})", "custom_collections": {
        "mine": [{"_id": {"$oid": "603f7e1b9b1d8c2b4c8a0001"}, "x": 1}]}}).json()
    assert body["data"] == [{"_id": {"$oid": "603f7e1b9b1d8c2b4c8a0001"}, "x": 1}]


# SQL ----------------------------------------------------------------------------------
def test_sql_select_rows_are_objects(client) -> None:
    body = client.post("/api/sql/run", json={"query": "select 1 as a", "limit": 5}).json()
    assert body == {"affectedRows": 0, "columns": ["a"], "duration": body["duration"], "operation": "select",
                    "rowCount": 1, "rows": [{"a": 1}], "status": "ok"}


def test_sql_mutation_returns_the_sandbox_state_which_round_trips(client) -> None:
    first = client.post("/api/sql/run", json={"query": "delete from users where userid = 'usr_1005'"}).json()
    assert first["operation"] == "delete" and first["affectedRows"] == 1 and "users" in first["tables"]
    after = client.post("/api/sql/run", json={"query": "select count(*) as n from users",
                                               "tables": first["tables"]}).json()
    assert after["rows"] == [{"n": 131}] and "tables" in after


def test_sql_errors_are_200_with_status_error(client) -> None:
    response = client.post("/api/sql/run", json={"query": "selec x"})
    assert response.status_code == 200 and response.json()["status"] == "error"
    assert client.post("/api/sql/run", json={"query": ""}).json()["error"] == "SQL query is required"


def test_sql_tables(client) -> None:
    body = client.get("/api/sql/tables").json()
    assert body["status"] == "ok"
    users = next(t for t in body["tables"] if t["name"] == "users")
    assert users["rowCount"] == 132 and users["columns"] == sorted(users["columns"]) and "email" in users["columns"]


# Runs ---------------------------------------------------------------------------------
def test_run_javascript(client) -> None:
    pytest.importorskip("quickjs")
    body = client.post("/api/sandbox/run", json={"language": "javascript", "code": "console.log(1+1)"}).json()
    assert body == {"code": 0, "engine": "quickjs", "output": "2", "status": "ok", "stderr": "", "stdout": "2"}
    failed = client.post("/api/sandbox/run", json={"language": "javascript", "code": "throw new Error('x')"}).json()
    assert failed["status"] == "ok" and failed["code"] == 1


def test_warmup_never_answers_with_an_error(client) -> None:
    for language in ("javascript", "cobol"):
        answer = client.post("/api/sandbox/warmup", json={"language": language})
        assert answer.status_code == 200 and answer.json()["status"] == "ok"
    assert answer.json()["ready"] is False


def test_run_unavailable_runtime_and_unsupported_language(client) -> None:
    c = client.post("/api/sandbox/run", json={"language": "c", "code": "int main(){}"}).json()
    assert c["status"] == "ok" and c["code"] == 1 and c["engine"] == "unavailable" and c["stderr"]
    bad = client.post("/api/sandbox/run", json={"language": "cobol", "code": "x"})
    assert bad.status_code == 200
    assert bad.json() == {"code": 1, "engine": "", "output": "Unsupported language: cobol", "status": "ok",
                          "stderr": "Unsupported language: cobol", "stdout": ""}


def test_run_streams_classic_ndjson(client) -> None:
    pytest.importorskip("quickjs")
    response = client.post("/api/sandbox/run", json={"language": "javascript", "code": "console.log(5)"},
                           headers={"Accept": "application/x-ndjson, application/json"})
    assert response.headers["content-type"].startswith("application/x-ndjson")
    lines = [json.loads(line) for line in response.text.splitlines() if line.strip()]
    assert lines[0]["type"] == "progress" and lines[0]["percent"] == 2.0
    assert [line.get("stage") for line in lines[:-1]] == ["queued", "validate", "prepare", "run", "done"]
    assert lines[-1] == {"type": "result", "httpStatus": 200, "data": {
        "status": "ok", "stdout": "5", "stderr": "", "code": 0, "output": "5", "engine": "quickjs"}}


def test_rate_limited_run_has_the_classic_shape(tmp_path: Path) -> None:
    env = {"CODELEAF_RUNTIME_DIR": str(tmp_path / "r"), "CODELEAF_RUNTIME_CACHE": str(tmp_path / "c")}
    client = Harness(SERVICES, env=env, settings={"rate_limits_enabled": True}).anonymous()
    responses = [client.post("/api/sandbox/run", json={"language": "c", "code": "x"}) for _ in range(30)]
    limited = next(r for r in responses if r.status_code == 429)
    body = limited.json()
    assert body["code"] == "RATE_LIMITED" and body["status"] == "error" and isinstance(body["retryAfter"], int)
    assert "running code too fast" in body["error"] and int(limited.headers["Retry-After"]) == body["retryAfter"]


def test_a_limited_answer_says_how_busy_the_platform_is_in_every_route_family() -> None:
    error = {"code": "RATE_LIMITED", "message": "Wait", "details": {
        "rule": "exam.run", "limit": {"burst": 3, "every": 10.0}, "retryAfter": 7.31, "level": "busy", "tightened": True}}
    facts = {"code": "RATE_LIMITED", "status": "error", "level": "busy", "tightened": True,
             "limit": {"rule": "exam.run", "burst": 3, "every": 10.0}}
    workspace, wait = rate_limit_body(error, "running code")
    mentor = failure_body(429, error)[1]
    student = error_outcome(429, {"error": error})[1]

    assert wait == workspace["retryAfter"] == 8 and mentor["retryAfter"] == student["retryAfter"] == 7.31
    for body in (workspace, mentor, student):
        assert {key: body[key] for key in facts} == facts


def test_queued_and_error_shapes() -> None:
    assert queued({"job": {"id": "j1", "state": "queued", "position": 2}}) == {
        "status": "queued", "job": "queued", "jobId": "j1", "position": 2}
    assert queued({"job": {"id": "j1", "state": "running", "position": None}}) == {
        "status": "queued", "job": "running", "jobId": "j1"}
    assert queued({"job": {"id": "j1", "state": "queued", "position": 2, "estimatedWaitSeconds": 9}}) == {
        "status": "queued", "job": "queued", "jobId": "j1", "position": 2, "estimatedWaitSeconds": 9}
    status, body, _ = run_answer(202, {"job": {"id": "j1", "state": "queued", "position": 0}}, "python")
    assert status == 200 and body["status"] == "queued"
    status, body, _ = run_answer(500, {"error": {"code": "EXECUTION_EMPTY", "message": "none"}}, "python")
    assert status == 503 and body["status"] == "error"


def test_jobs_unknown_is_classic_404(client) -> None:
    response = client.get("/api/jobs/abc")
    assert response.status_code == 404 and response.json() == {"error": "Job not found", "status": "error"}


def test_sandbox_health(client) -> None:
    body = client.get("/api/sandbox/health", params={"lang": "c"}).json()
    assert body["status"] == "degraded" and set(body["languages"]) == {"c"}
    assert body["languages"]["c"]["ok"] is False and "javaSandbox" in body and "totalMs" in body
