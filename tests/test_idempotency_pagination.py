"""Idempotency keys on writes, and bounded pages on list endpoints."""

import uuid

import pytest

from api.index import app
from services.shared import idempotency_middleware, redis_client


@pytest.fixture
def client():
    app.testing = True
    return app.test_client()


def _create(client, key, title="Idem exam"):
    return client.post("/api/exam/room/create", json={"title": title, "mentorId": "m-idem", "duration": 30},
                       headers={"Idempotency-Key": key})


def test_same_key_creates_the_room_once_and_replays_the_answer(client):
    key = uuid.uuid4().hex
    first = _create(client, key)
    again = _create(client, key)
    assert first.status_code == again.status_code
    assert first.get_json()["roomId"] == again.get_json()["roomId"]
    assert again.headers.get("Idempotent-Replayed") == "true"
    assert "Idempotent-Replayed" not in first.headers
    redis_client.delete_room(first.get_json()["roomId"])


def test_without_a_key_every_request_runs(client):
    a = client.post("/api/exam/room/create", json={"title": "No key", "mentorId": "m-idem"}).get_json()
    b = client.post("/api/exam/room/create", json={"title": "No key", "mentorId": "m-idem"}).get_json()
    assert a["roomId"] != b["roomId"]
    for r in (a, b):
        redis_client.delete_room(r["roomId"])


def test_reusing_a_key_for_a_different_request_is_refused(client):
    key = uuid.uuid4().hex
    first = _create(client, key, "One")
    other = _create(client, key, "Two")
    assert other.status_code == 422 and other.get_json()["code"] == "IDEMPOTENCY_KEY_REUSED"
    redis_client.delete_room(first.get_json()["roomId"])


def test_a_duplicate_while_the_first_is_running_gets_409(client):
    key = uuid.uuid4().hex
    import hashlib
    from services.shared.idempotency_middleware import _coll
    body = b'{"title": "Busy", "mentorId": "m-idem"}'
    owner = "ip:127.0.0.1"
    storage_id = hashlib.sha256(f"{owner}|POST|/api/exam/room/create|{key}".encode()).hexdigest()
    from datetime import datetime, timedelta, timezone
    _coll().insert_one({"_id": storage_id, "state": "pending", "bodyHash": hashlib.sha256(body).hexdigest(),
                        "expireAt": datetime.now(timezone.utc) + timedelta(seconds=60)})
    res = client.post("/api/exam/room/create", data=body, content_type="application/json", headers={"Idempotency-Key": key})
    assert res.status_code == 409 and res.get_json()["code"] == "IDEMPOTENCY_IN_PROGRESS"
    _coll().delete_one({"_id": storage_id})


def test_server_errors_are_not_stored_so_a_retry_runs_again(client, monkeypatch):
    from services.exam import room_service
    key = uuid.uuid4().hex
    monkeypatch.setattr(room_service.RoomService, "create_room", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db down")))
    assert _create(client, key).status_code >= 500
    monkeypatch.undo()
    ok = _create(client, key)
    assert ok.status_code == 200 and "Idempotent-Replayed" not in ok.headers
    redis_client.delete_room(ok.get_json()["roomId"])


def test_query_results_are_capped(client):
    from api.routes import database_routes
    assert database_routes.MAX_QUERY_RESULTS == 1000
