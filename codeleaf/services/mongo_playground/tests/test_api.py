"""Mongo playground HTTP API."""

from __future__ import annotations

import pytest

from codeleaf.app.testing import Harness
from codeleaf.common.ratelimit import RateLimiter
from codeleaf.contracts.events import CollectionSchemaViewed, MongoQueryExecuted

QUERIES = "/api/v1/mongo/queries"


@pytest.fixture
def harness() -> Harness:
    return Harness(services=["datasets", "mongo_playground"])


def test_lists_practice_collections(harness: Harness) -> None:
    body = harness.anonymous().get("/api/v1/mongo/collections").json()
    assert {"name": "orders", "count": 160} in body["items"]
    assert body["total"] == 5


def test_schema_infers_types_and_publishes_event(harness: Harness) -> None:
    response = harness.client.get("/api/v1/mongo/collections/orders/schema")
    assert response.status_code == 200
    body = response.json()
    assert body["collection"] == "orders" and body["count"] == 160
    assert body["fields"]["_id"] == ["ObjectId"]
    assert body["fields"]["orderDate"] == ["Date"]
    assert body["fields"]["payment.status"] == ["String"]
    assert body["fields"]["items"] == ["Array"]
    assert harness.events.of_type(CollectionSchemaViewed)[0].collection == "orders"


def test_sample_returns_json_safe_documents(harness: Harness) -> None:
    body = harness.client.get("/api/v1/mongo/collections/orders/sample", params={"limit": 2}).json()
    assert body["collection"] == "orders" and len(body["documents"]) == 2
    assert body["documents"][0]["_id"] == "603f7e2b9b1d8c2b4c8b0001"
    assert body["documents"][0]["orderDate"].endswith("Z")
    assert harness.client.get("/api/v1/mongo/collections/orders/sample", params={"limit": 51}).status_code == 422


def test_unknown_collection_is_404(harness: Harness) -> None:
    for path in ("/api/v1/mongo/collections/nope/schema", "/api/v1/mongo/collections/nope/sample"):
        response = harness.client.get(path)
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "NOT_FOUND"


def test_runs_a_query_over_practice_data(harness: Harness) -> None:
    response = harness.client.post(QUERIES, json={
        "query": "db.orders.find({ 'payment.status': 'PAID' }, { orderId: 1, _id: 0 }).sort({ totalAmount: -1 })",
        "limit": 2})
    assert response.status_code == 200
    body = response.json()
    assert body["count"] == 2 and body["truncated"] is True
    assert body["operation"] == "find" and body["collection"] == "orders"
    assert set(body) == {"documents", "count", "operation", "collection", "durationMs", "truncated", "translated"}
    assert body["translated"].startswith('db.orders.find({ "payment.status": "PAID" }')
    event = harness.events.of_type(MongoQueryExecuted)[-1]
    assert event.collections == ("orders",) and event.ok is True


def test_one_users_writes_never_reach_another_user(harness: Harness) -> None:
    alice, bob = harness.anonymous(), harness.anonymous()
    assert alice.post(QUERIES, json={"query": "db.orders.deleteMany({})"}).json()["documents"][0]["deletedCount"] == 160
    assert alice.post(QUERIES, json={"query": "db.orders.drop()"}).status_code == 200
    assert bob.post(QUERIES, json={"query": "db.orders.countDocuments({})"}).json()["documents"] == [160]


def test_custom_collections_shadow_practice_data(harness: Harness) -> None:
    response = harness.client.post(QUERIES, json={
        "query": "db.orders.find({ _id: ObjectId('603f7e2b9b1d8c2b4c8b0009') })",
        "collections": {"orders": [{"_id": {"$oid": "603f7e2b9b1d8c2b4c8b0009"},
                                    "at": {"$date": "2024-01-31T09:00:00Z"}}]}})
    assert response.status_code == 200
    assert response.json()["documents"] == [{"_id": "603f7e2b9b1d8c2b4c8b0009", "at": "2024-01-31T09:00:00.000Z"}]


def test_lookup_loads_referenced_practice_collections(harness: Harness) -> None:
    response = harness.client.post(QUERIES, json={"query": """db.orders.aggregate([
        { $match: { userId: "usr_1005" } }, { $limit: 1 },
        { $lookup: { from: "users", localField: "userId", foreignField: "userId", as: "user" } },
        { $project: { _id: 0, n: { $size: "$user" } } }])"""})
    assert response.status_code == 200
    assert response.json()["documents"] == [{"n": 1}]


@pytest.mark.parametrize("body", [
    {"query": ""},
    {"query": "db.orders.find()", "limit": 0},
    {"query": "db.orders.find()", "limit": 1001},
    {"query": "x" * 100_001},
    {"query": "db.orders.find()", "collections": {f"c{i}": [] for i in range(21)}},
    {"query": "db.orders.find()", "collections": {"a": [{"n": i} for i in range(5001)]}},
    {"query": "db.orders.find()", "collections": {"bad name$": [{}]}},
    {"query": "db.orders.find()", "collections": {"a": [{"_id": {"$oid": "nope"}}]}},
])
def test_invalid_requests_are_422(harness: Harness, body: dict) -> None:
    response = harness.client.post(QUERIES, json=body)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_FAILED"


def test_query_errors_are_400_with_position_and_event(harness: Harness) -> None:
    response = harness.client.post(QUERIES, json={"query": "db.orders.find({ status: PAID })"})
    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "QUERY_FAILED"
    assert error["details"]["column"] == 26
    assert harness.events.of_type(MongoQueryExecuted)[-1].ok is False


def test_snippets_are_listed(harness: Harness) -> None:
    body = harness.client.get("/api/v1/mongo/snippets").json()
    assert body["total"] == len(body["items"]) > 10
    first = body["items"][0]
    assert set(first) == {"name", "prefix", "body", "description", "category", "tags"}


def test_every_bundled_whole_query_snippet_runs(harness: Harness) -> None:
    # Some snippets are pipeline-stage fragments to paste into aggregate([...]).
    whole = [s for s in harness.client.get("/api/v1/mongo/snippets").json()["items"] if s["body"].startswith("db.")]
    assert len(whole) > 5
    for snippet in whole:
        response = harness.client.post(QUERIES, json={"query": snippet["body"]})
        assert response.status_code == 200, (snippet["name"], response.json())


def test_queries_are_rate_limited() -> None:
    harness = Harness(services=["datasets", "mongo_playground"], settings={"rate_limits_enabled": True})
    harness.container.resolve(RateLimiter).update(adaptive={"enabled": False})  # the declared limits, whatever the load
    statuses = [harness.client.post(QUERIES, json={"query": "db.orders.findOne()"}).status_code for _ in range(9)]
    assert statuses.count(200) == 8 and statuses[-1] == 429


def test_sample_and_queries_can_answer_in_extended_json(harness: Harness) -> None:
    sample = harness.client.get("/api/v1/mongo/collections/orders/sample",
                                params={"limit": 1, "format": "extended"}).json()["documents"][0]
    assert sample["_id"] == {"$oid": "603f7e2b9b1d8c2b4c8b0001"}
    assert set(sample["orderDate"]) == {"$date"}
    body = harness.client.post(QUERIES, params={"format": "extended"},
                               json={"query": "db.orders.find({}, { orderDate: 1 })", "limit": 1}).json()
    assert body["documents"][0]["_id"] == {"$oid": "603f7e2b9b1d8c2b4c8b0001"}
    assert set(body["documents"][0]["orderDate"]) == {"$date"}
    plain = harness.client.post(QUERIES, json={"query": "db.orders.find({})", "limit": 1}).json()
    assert plain["documents"][0]["_id"] == "603f7e2b9b1d8c2b4c8b0001"
    assert harness.client.get("/api/v1/mongo/collections/orders/sample", params={"format": "bson"}).status_code == 422


def test_sample_pages_with_offset(harness: Harness) -> None:
    first = harness.client.get("/api/v1/mongo/collections/orders/sample", params={"limit": 3}).json()["documents"]
    page = harness.client.get("/api/v1/mongo/collections/orders/sample",
                              params={"limit": 2, "offset": 1}).json()["documents"]
    assert page == first[1:3]
