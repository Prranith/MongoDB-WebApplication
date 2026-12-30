from __future__ import annotations

import httpx
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.app.testing import Harness
from codeleaf.contracts.events import CollectionSchemaViewed, MongoQueryExecuted
from codeleaf.services.analytics.domain.model import ClientId, Counter
from codeleaf.services.analytics.infrastructure.upstash_store import UpstashAnalyticsStore

CLIENT = "client-abc123"


@pytest.fixture
def harness() -> Harness:
    return Harness(services=["analytics"])


def test_launch_counts_visit_and_returns_summary(harness: Harness) -> None:
    response = harness.client.post("/api/v1/analytics/launches", json={"clientId": CLIENT})

    assert response.status_code == 200
    body = response.json()
    assert body["launches"] == 1
    assert body["uniqueVisitors"] == 1
    assert body["activeUsers"] == 1


def test_repeat_visits_count_launches_but_one_visitor(harness: Harness) -> None:
    for _ in range(3):
        harness.client.post("/api/v1/analytics/launches", json={"clientId": CLIENT})

    body = harness.client.get("/api/v1/analytics/summary").json()
    assert body["launches"] == 3
    assert body["uniqueVisitors"] == 1


def test_visitor_stops_being_active_after_the_window(harness: Harness) -> None:
    harness.client.post("/api/v1/analytics/launches", json={"clientId": CLIENT})
    harness.clock.advance(4 * 60 + 5)   # one heartbeat later: still here
    assert harness.client.get("/api/v1/analytics/summary").json()["activeUsers"] == 1
    harness.clock.advance(6 * 60)

    assert harness.client.get("/api/v1/analytics/summary").json()["activeUsers"] == 0

    harness.client.post("/api/v1/analytics/heartbeats", json={"clientId": CLIENT})
    assert harness.client.get("/api/v1/analytics/summary").json()["activeUsers"] == 1


def test_invalid_client_id_is_rejected(harness: Harness) -> None:
    response = harness.client.post("/api/v1/analytics/launches", json={"clientId": "bad id!"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_FAILED"


def test_events_from_other_services_update_counters(harness: Harness) -> None:
    harness.events.publish(MongoQueryExecuted(collections=("orders",), ok=True))
    harness.events.publish(CollectionSchemaViewed(collection="orders"))
    harness.events.publish(CollectionSchemaViewed(collection="orders"))

    body = harness.client.get("/api/v1/analytics/summary").json()
    assert body["queries"] == 1
    assert body["schemaViews"] == 2
    assert body["collectionViews"] == {"orders": 2}


def test_unsafe_collection_names_are_ignored(harness: Harness) -> None:
    harness.events.publish(CollectionSchemaViewed(collection="$where{}"))

    assert harness.client.get("/api/v1/analytics/summary").json()["collectionViews"] == {}


def test_launches_are_rate_limited() -> None:
    harness = Harness(services=["analytics"], settings={"rate_limits_enabled": True})
    statuses = [harness.client.post("/api/v1/analytics/launches", json={"clientId": CLIENT}).status_code
                for _ in range(25)]

    assert statuses.count(200) == 20
    limited = harness.client.post("/api/v1/analytics/launches", json={"clientId": CLIENT})
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "RATE_LIMITED"
    assert "Retry-After" in limited.headers


def test_upstash_store_sends_pipeline_commands() -> None:
    seen: list[list[list[str]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        commands = __import__("json").loads(request.content)
        seen.append(commands)
        return httpx.Response(200, json=[{"result": 1} for _ in commands])

    store = UpstashAnalyticsStore("https://redis.example", "token",
                                  client=httpx.Client(transport=httpx.MockTransport(handler)))
    store.record_visit(ClientId(CLIENT), FrozenClock().timestamp())
    store.increment(Counter.QUERIES)

    assert [c[0] for c in seen[0]] == ["INCR", "PFADD", "ZADD"]
    assert seen[1] == [["INCRBY", "queries_executed", "1"]]
