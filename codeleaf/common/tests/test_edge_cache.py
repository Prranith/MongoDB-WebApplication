"""Public, user-independent reads are marked so the CDN can share them; nothing else is."""

from __future__ import annotations

import pytest
from fastapi import FastAPI, Response
from fastapi.testclient import TestClient

from codeleaf.app.testing import Harness
from codeleaf.common.http.edge_cache import BUNDLED_DATA, SLOW_CHANGING, EdgeCacheMiddleware, EdgeCacheRule


def _app() -> TestClient:
    app = FastAPI()

    @app.get("/public")
    def public() -> dict:
        return {"ok": True}

    @app.get("/public/missing")
    def missing() -> Response:
        return Response(status_code=404)

    @app.get("/public/cookie")
    def cookie(response: Response) -> dict:
        response.set_cookie("session", "x")
        return {}

    @app.get("/public/own")
    def own(response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        return {}

    @app.post("/public")
    def write() -> dict:
        return {}

    @app.get("/private")
    def private() -> dict:
        return {}

    app.add_middleware(EdgeCacheMiddleware, rules=[EdgeCacheRule(r"/public(/.*)?", "public, s-maxage=60")])
    return TestClient(app)


def test_a_matching_successful_get_is_marked_shareable() -> None:
    client = _app()

    assert client.get("/public").headers["cache-control"] == "public, s-maxage=60"
    assert client.head("/public").headers.get("cache-control") in (None, "public, s-maxage=60")


@pytest.mark.parametrize("method,path", [("GET", "/public/missing"), ("GET", "/public/cookie"),
                                         ("POST", "/public"), ("GET", "/private")])
def test_errors_cookies_writes_and_other_paths_are_never_shared(method: str, path: str) -> None:
    assert _app().request(method, path).headers.get("cache-control") is None


def test_a_route_that_sets_its_own_cache_policy_keeps_it() -> None:
    assert _app().get("/public/own").headers["cache-control"] == "no-store"


def test_rules_match_the_whole_path() -> None:
    rule = EdgeCacheRule(r"/api/v1/datasets", BUNDLED_DATA)

    assert rule.matches("/api/v1/datasets")
    assert not rule.matches("/api/v1/datasets/extra") and not rule.matches("/x/api/v1/datasets")


@pytest.fixture(scope="module")
def client() -> TestClient:
    return Harness(services=["identity", "notification", "datasets", "mongo_playground", "sql_playground",
                             "classic_api"]).client


@pytest.mark.parametrize("path,policy", [
    ("/api/v1/datasets", BUNDLED_DATA), ("/api/v1/mongo/collections", BUNDLED_DATA),
    ("/api/v1/mongo/snippets", BUNDLED_DATA), ("/api/v1/sql/tables", BUNDLED_DATA),
    ("/api/v1/colleges", SLOW_CHANGING), ("/api/snippets", BUNDLED_DATA), ("/api/collections", BUNDLED_DATA),
    ("/api/auth/colleges", SLOW_CHANGING),
])
def test_services_mark_their_public_reads(client: TestClient, path: str, policy: str) -> None:
    response = client.get(path)

    assert response.status_code == 200
    assert response.headers["cache-control"] == policy


def test_samples_are_shared_but_schema_views_are_not_because_analytics_counts_them(client: TestClient) -> None:
    name = client.get("/api/v1/mongo/collections").json()["items"][0]["name"]

    assert client.get(f"/api/v1/mongo/collections/{name}/sample").headers["cache-control"] == BUNDLED_DATA
    assert client.get(f"/api/sample/{name}?limit=100").headers["cache-control"] == BUNDLED_DATA
    assert "cache-control" not in client.get(f"/api/v1/mongo/collections/{name}/schema").headers
    assert "cache-control" not in client.get(f"/api/schema/{name}").headers


def test_a_missing_collection_is_not_shared(client: TestClient) -> None:
    response = client.get("/api/sample/no-such-collection")

    assert response.status_code == 404 and "cache-control" not in response.headers


def test_signed_in_reads_are_never_marked(client: TestClient) -> None:
    for path in ("/api/auth/me", "/api/v1/users/me", "/api/auth/profile"):
        assert "public" not in client.get(path).headers.get("cache-control", "")
