"""Requests Vercel routes to the function after the filesystem step reach the app under the requested path."""

from __future__ import annotations

from fastapi.testclient import TestClient

from codeleaf.app.testing import Harness
from codeleaf.app.vercel import OriginalPathMiddleware, restore


def _scope(path: str, query: str) -> dict:
    return {"type": "http", "path": path, "raw_path": path.encode(), "query_string": query.encode()}


def test_the_requested_path_is_restored_and_the_carrier_removed() -> None:
    scope = restore(_scope("/api/index.py", "__codeleaf_path=api/v1/health"))

    assert scope["path"] == "/api/v1/health" and scope["raw_path"] == b"/api/v1/health"
    assert scope["query_string"] == b""


def test_the_browsers_own_query_is_kept_as_sent() -> None:
    scope = restore(_scope("/api/index.py", "limit=100&q=a%20b&__codeleaf_path=api/sample/users"))

    assert scope["path"] == "/api/sample/users"
    assert scope["query_string"] == b"limit=100&q=a%20b"


def test_encoded_paths_are_decoded_once() -> None:
    scope = restore(_scope("/api/index.py", "__codeleaf_path=j/123%204567"))

    assert scope["path"] == "/j/123 4567" and scope["raw_path"] == b"/j/123%204567"


def test_the_root_and_requests_without_a_carrier() -> None:
    assert restore(_scope("/api/index.py", "__codeleaf_path="))["path"] == "/"
    untouched = _scope("/api/index.py", "a=1")
    assert restore(untouched) is untouched


def test_the_app_answers_the_requested_route_through_the_entry_file() -> None:
    client = TestClient(OriginalPathMiddleware(Harness(services=["web"]).app))

    health = client.get("/api/index.py?__codeleaf_path=api/v1/health")
    assert health.status_code == 200 and health.json()["status"] == "ok"
    invite = client.get("/api/index.py?__codeleaf_path=j/12345678901")
    assert "window.__CODELEAF_INVITE" in invite.text
    assert client.get("/api/v1/health").status_code == 200  # local runs never carry the parameter
