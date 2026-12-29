"""SQL playground HTTP API."""

from __future__ import annotations

import pytest

from codeleaf.app.testing import Harness
from codeleaf.common.ratelimit import RateLimiter

QUERIES = "/api/v1/sql/queries"


@pytest.fixture
def harness() -> Harness:
    return Harness(services=["datasets", "sql_playground"])


def test_lists_default_practice_tables(harness: Harness) -> None:
    body = harness.anonymous().get("/api/v1/sql/tables").json()
    assert body["total"] == 5
    orders = next(t for t in body["items"] if t["name"] == "orders")
    assert orders["rowCount"] == 160
    columns = {c["name"]: c["type"] for c in orders["columns"]}
    assert columns["id"] == "TEXT"              # ObjectId -> hex text
    assert columns["payment_status"] == "TEXT"  # nested objects flatten to a_b
    assert columns["totalamount"] == "REAL"


def test_queries_default_to_practice_tables_and_return_state(harness: Harness) -> None:
    response = harness.client.post(QUERIES, json={
        "query": "SELECT orderid, orderdate FROM orders ORDER BY orderid LIMIT 2"})
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"columns", "rows", "rowCount", "affectedRows", "operation", "statements", "durationMs",
                         "truncated", "tables", "lastOperation"}
    assert body["columns"] == ["orderid", "orderdate"]
    assert body["rows"][0] == ["ord_5001", "2024-10-15T11:24:00.000Z"]
    assert body["rowCount"] == 2 and body["operation"] == "select"
    assert body["lastOperation"] == "select"
    assert set(body["tables"]) == {"elite", "inventory", "orders", "shipments", "users"}


def test_browser_keeps_state_between_runs(harness: Harness) -> None:
    created = harness.client.post(QUERIES, json={"query": "CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT);"
                                                          "INSERT INTO t VALUES (1, 'a')", "tables": {}}).json()
    assert created["affectedRows"] == 1
    again = harness.client.post(QUERIES, json={"query": "INSERT INTO t VALUES (2, 'b'); SELECT n FROM t ORDER BY id",
                                               "tables": created["tables"]}).json()
    assert again["rows"] == [["a"], ["b"]]
    assert again["tables"]["t"]["schema"][0] == {"name": "id", "type": "INTEGER", "notnull": False, "pk": 1,
                                                 "default": None}


def test_one_users_changes_never_reach_another(harness: Harness) -> None:
    harness.anonymous().post(QUERIES, json={"query": "DELETE FROM orders WHERE 1 = 1"})
    count = harness.anonymous().post(QUERIES, json={"query": "SELECT COUNT(*) FROM orders"}).json()
    assert count["rows"] == [[160]]


@pytest.mark.parametrize("body", [
    {"query": ""},
    {"query": "SELECT 1", "limit": 0},
    {"query": "SELECT 1", "limit": 1001},
    {"query": "x" * 100_001},
    {"query": "SELECT 1", "tables": {"t": "rows"}},
])
def test_invalid_requests_are_422(harness: Harness, body: dict) -> None:
    response = harness.client.post(QUERIES, json=body)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_FAILED"


def test_sql_errors_are_400(harness: Harness) -> None:
    for query in ("DELETE FROM orders", "PRAGMA table_info(orders)", "SELECT * FROM nope"):
        response = harness.client.post(QUERIES, json={"query": query})
        assert response.status_code == 400, query
        assert response.json()["error"]["code"] == "QUERY_FAILED"


def test_queries_are_rate_limited() -> None:
    harness = Harness(services=["datasets", "sql_playground"], settings={"rate_limits_enabled": True})
    harness.container.resolve(RateLimiter).update(adaptive={"enabled": False})  # the declared limits, whatever the load
    statuses = [harness.client.post(QUERIES, json={"query": "SELECT 1", "tables": {}}).status_code for _ in range(9)]
    assert statuses.count(200) == 8 and statuses[-1] == 429
