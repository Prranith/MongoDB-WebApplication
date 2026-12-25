"""The classic playground reads answer in the original shapes."""

from __future__ import annotations

from codeleaf.app.testing import Harness

SERVICES = ["datasets", "mongo_playground", "analytics", "classic_api"]


def test_snippets_are_grouped_by_category_with_sorted_keys() -> None:
    client = Harness(SERVICES).anonymous()
    response = client.get("/api/snippets")
    assert response.status_code == 200
    body = response.json()
    assert list(body) == ["snippets"]
    assert list(body["snippets"]) == sorted(body["snippets"])  # Flask sorted the categories
    first = next(iter(body["snippets"].values()))[0]
    assert sorted(first) == ["body", "category", "description", "name", "prefix"]


def test_collections_and_schemas() -> None:
    client = Harness(SERVICES).anonymous()
    collections = client.get("/api/collections").json()["collections"]
    assert {"name": "users", "count": 132} in collections

    one = client.get("/api/schema/users").json()
    assert one["collection"] == "users" and one["count"] == 132 and one["schema"]["email"] == ["String"]
    every = client.get("/api/schema").json()["schemas"]
    assert set(every) == {c["name"] for c in collections}


def test_errors_use_the_classic_flat_shape() -> None:
    client = Harness(SERVICES).anonymous()
    response = client.get("/api/schema/nope")
    body = response.json()
    assert response.status_code >= 400 and isinstance(body["error"], str) and "code" in body
