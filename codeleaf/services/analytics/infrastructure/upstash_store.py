"""Analytics counters in Upstash Redis over its REST pipeline API."""

from __future__ import annotations

from typing import Any

import httpx

from codeleaf.common.errors import ServiceUnavailable
from codeleaf.services.analytics.domain.model import AnalyticsSnapshot, ClientId, Counter

_KEYS = {Counter.LAUNCHES: "total_launches", Counter.QUERIES: "queries_executed",
         Counter.SCHEMA_VIEWS: "total_profile_visits"}
_VISITORS = "unique_visitors"   # HyperLogLog
_ACTIVE = "active_users"        # sorted set scored by last-seen time
_COLLECTIONS = "collection_visits"  # hash


class UpstashAnalyticsStore:
    def __init__(self, url: str, token: str, *, client: httpx.Client | None = None, timeout: float = 3.0) -> None:
        self._url = f"{url}/pipeline"
        self._client = client or httpx.Client(timeout=timeout, headers={"Authorization": f"Bearer {token}"})

    def record_visit(self, client: ClientId, at: float) -> None:
        self._pipeline([["INCR", _KEYS[Counter.LAUNCHES]], ["PFADD", _VISITORS, client.value],
                        ["ZADD", _ACTIVE, str(at), client.value]])

    def mark_active(self, client: ClientId, at: float) -> None:
        self._pipeline([["ZADD", _ACTIVE, str(at), client.value]])

    def increment(self, counter: Counter, by: int = 1) -> None:
        self._pipeline([["INCRBY", _KEYS[counter], str(by)]])

    def increment_collection(self, collection: str) -> None:
        self._pipeline([["HINCRBY", _COLLECTIONS, collection, "1"]])

    def snapshot(self, *, active_since: float) -> AnalyticsSnapshot:
        results = self._pipeline([
            ["ZREMRANGEBYSCORE", _ACTIVE, "-inf", f"({active_since}"],
            ["GET", _KEYS[Counter.LAUNCHES]], ["PFCOUNT", _VISITORS], ["ZCARD", _ACTIVE],
            ["GET", _KEYS[Counter.QUERIES]], ["GET", _KEYS[Counter.SCHEMA_VIEWS]], ["HGETALL", _COLLECTIONS],
        ])
        flat = results[6] or []
        views = {flat[i]: int(flat[i + 1]) for i in range(0, len(flat) - 1, 2)}
        return AnalyticsSnapshot(launches=_int(results[1]), unique_visitors=_int(results[2]),
                                 active_users=_int(results[3]), queries=_int(results[4]),
                                 schema_views=_int(results[5]), collection_views=views)

    def _pipeline(self, commands: list[list[str]]) -> list[Any]:
        try:
            response = self._client.post(self._url, json=commands)
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise ServiceUnavailable("Analytics storage is unavailable") from exc
        return [item.get("result") for item in payload]


def _int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0
