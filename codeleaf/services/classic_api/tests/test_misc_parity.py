"""Round-2 parity: small user-visible behaviours that must match the classic app."""

from __future__ import annotations

from codeleaf.app.testing import Harness
from codeleaf.common.ratelimit import RateLimiter
from codeleaf.contracts.room_ids import RoomIdRegistry
from codeleaf.services.classic_api.tests.test_meeting import FakeRoomIdRegistry, _room


def test_meeting_join_with_a_blank_name_is_anonymous_like_the_classic_app() -> None:
    harness = Harness(["meeting", "classic_api"], fakes={RoomIdRegistry: FakeRoomIdRegistry()})
    _, guest, room = _room(harness)
    joined = guest.post("/api/meeting/join", json={"roomId": room, "participantName": "   ", "peerId": "p-g"})
    assert joined.status_code == 200
    assert joined.json()["participantName"] == "Anonymous"  # not the account name "Gus Guest"


# Workspace error texts and script operations ------------------------------------------
def _workspace() -> Harness:
    return Harness(["datasets", "mongo_playground", "sql_playground", "classic_api"])


def test_sql_error_texts_use_the_classic_wording() -> None:
    client = _workspace().client
    blocked = client.post("/api/sql/run", json={"query": "PRAGMA table_info(users)"}).json()
    assert blocked == {"status": "error", "error": "This SQL operation is not allowed in the sandbox",
                       "duration": 0.0}
    start = client.post("/api/sql/run", json={"query": "SELEC 1"}).json()
    assert start["error"] == "Supported SQL starts with SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, or WITH"
    missing = client.post("/api/sql/run", json={"query": "SELECT * FROM nosuch"}).json()
    assert missing["error"] == "no such table: nosuch"  # engine messages pass through unchanged


def test_a_sql_script_is_named_after_its_last_statement() -> None:
    client = _workspace().client
    body = client.post("/api/sql/run", json={
        "query": "CREATE TABLE t(a int); INSERT INTO t VALUES(1); SELECT * FROM t"}).json()
    assert body["operation"] == "select" and body["rows"] == [{"a": 1}] and body["affectedRows"] == 1
    write = client.post("/api/sql/run", json={"query": "CREATE TABLE t(a int); INSERT INTO t VALUES(1)"}).json()
    assert write["operation"] == "insert"


def test_mongo_engine_errors_use_the_classic_wording() -> None:
    client = _workspace().client
    bad_stage = client.post("/api/query", json={"query": "db.users.aggregate([{$bad:1}])"}).json()
    assert bad_stage["error"].startswith("$bad is not a valid operator for the aggregation pipeline.")
    assert "Not supported by the playground" not in bad_stage["error"] and "(line" not in bad_stage["error"]
    unknown = client.post("/api/query", json={"query": "db.users.find({a:{$nope:1}})"}).json()
    assert unknown["error"] == "Cursor error: unknown operator: $nope"


def test_unavailable_runtime_text_uses_the_classic_wording() -> None:
    from codeleaf.services.classic_api.routes.workspace import classic_unavailable, run_result

    v1 = "C++ code could not be run right now (wasmtime is not installed). Please try again shortly."
    classic = ("This program could not be run: built-in runtime unavailable: wasmtime is not installed. "
               "Please try again shortly.")
    assert classic_unavailable(v1) == classic
    assert run_result({"status": "unavailable", "stderr": v1, "output": v1, "exitCode": 1,
                       "engine": "clang-wasi", "stdout": ""})["stderr"] == classic
    other = "The code runner is busy right now. Please try again in a moment."
    assert classic_unavailable(other) == other


def test_mongo_and_sql_queries_share_one_rate_limit_budget_like_the_classic_workspace() -> None:
    harness = Harness(["datasets", "mongo_playground", "sql_playground", "classic_api"],
                      settings={"rate_limits_enabled": True})
    harness.container.resolve(RateLimiter).update(adaptive={"enabled": False})  # the declared limits, whatever the load
    client = harness.client
    for _ in range(8):  # the shared burst
        assert client.post("/api/query", json={"query": "db.users.find({}).limit(1)"}).status_code == 200
    limited = client.post("/api/sql/run", json={"query": "SELECT 1"})
    assert limited.status_code == 429 and limited.json()["code"] == "RATE_LIMITED"
