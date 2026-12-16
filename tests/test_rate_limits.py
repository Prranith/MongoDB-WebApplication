"""Token-bucket rate limits for workspace and exam runs and submits."""

import json
import uuid
from unittest.mock import patch

import pytest

from api.index import app
from services.compiler.compiler_service import CompilerService
from services.exam.room_service import RoomService
from services.shared import redis_client, token_bucket

PASS = [{"stdout": "3", "stderr": "", "code": 0}]


@pytest.fixture(autouse=True)
def limits_on(monkeypatch):
    monkeypatch.setenv("RATE_LIMITS", "1")
    db = redis_client.get_exam_db()
    db[token_bucket.BUCKETS].delete_many({})
    db[token_bucket.SETTINGS].delete_many({})
    token_bucket._settings_cache["at"] = 0.0
    yield
    db[token_bucket.BUCKETS].delete_many({})
    db[token_bucket.SETTINGS].delete_many({})
    token_bucket._settings_cache["at"] = 0.0


@pytest.fixture
def client():
    app.testing = True
    return app.test_client()


def _fake_run(*args, **kwargs):
    return {"stdout": "1\n", "stderr": "", "code": 0, "output": "1\n"}


def test_workspace_run_allows_the_burst_then_refuses_with_retry_after(client):
    burst = token_bucket.rules()["workspace.run"]["burst"]
    with patch.object(CompilerService, "run_code", side_effect=_fake_run):
        for _ in range(burst):
            assert client.post("/api/sandbox/run", json={"language": "python", "code": "print(1)"}).status_code == 200
        res = client.post("/api/sandbox/run", json={"language": "python", "code": "print(1)"})
    data = res.get_json()
    assert res.status_code == 429 and data["code"] == "RATE_LIMITED"
    assert data["retryAfter"] >= 1 and res.headers["Retry-After"] == str(data["retryAfter"])
    assert "too fast" in data["error"]


def test_tokens_refill_over_time(client):
    token_bucket.update_settings({"rules": {"workspace.query": {"burst": 1, "every": 2}}})
    first = token_bucket.consume("workspace.query", "user:x")
    second = token_bucket.consume("workspace.query", "user:x")
    assert first["allowed"] and not second["allowed"] and second["retryAfter"] == 2
    with patch("services.shared.token_bucket.time.time", return_value=__import__("time").time() + 2.1):
        assert token_bucket.consume("workspace.query", "user:x")["allowed"]


def test_each_user_has_their_own_bucket():
    token_bucket.update_settings({"rules": {"workspace.run": {"burst": 1, "every": 60}}})
    assert token_bucket.consume("workspace.run", "user:a")["allowed"]
    assert not token_bucket.consume("workspace.run", "user:a")["allowed"]
    assert token_bucket.consume("workspace.run", "user:b")["allowed"]


def test_admin_switch_turns_limits_off_live():
    token_bucket.update_settings({"rules": {"workspace.run": {"burst": 1, "every": 60}}})
    token_bucket.consume("workspace.run", "user:a")
    token_bucket.update_settings({"enabled": False})
    assert token_bucket.consume("workspace.run", "user:a")["allowed"]


def test_invalid_limits_are_rejected():
    with pytest.raises(ValueError):
        token_bucket.update_settings({"rules": {"workspace.run": {"burst": 0}}})
    with pytest.raises(ValueError):
        token_bucket.update_settings({"rules": {"nope": {"burst": 3}}})


def test_exam_submit_is_limited_per_student_not_per_ip(client):
    token_bucket.update_settings({"rules": {"exam.submit": {"burst": 1, "every": 60}}})
    mentor = f"m-{uuid.uuid4().hex[:6]}"
    room_id = RoomService.create_room("RL", mentor, False, 30, False, False, 10)["roomId"]
    question = {"id": "q1", "type": "coding", "title": "Add", "marks": 10, "allowedLanguages": ["python"],
                "testCases": [{"input": "1 2", "expectedOutput": "3", "isSample": True}]}
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "questions", json.dumps([question])]])
    RoomService.start_room(room_id, mentor)
    try:
        def submit(student):
            body = {"studentId": student, "questionId": "q1", "type": "coding", "marks": 10, "language": "python",
                    "code": "print(3)", "submissionKey": uuid.uuid4().hex}
            return client.post(f"/api/exam/room/{room_id}/submit", json=body)
        with patch("api.routes.exam_routes._assert_student_account"), \
                patch.object(CompilerService, "execute_batch", return_value=PASS):
            assert submit("s1").status_code == 200
            blocked = submit("s1")
            assert blocked.status_code == 429 and blocked.get_json()["code"] == "RATE_LIMITED"
            assert submit("s2").status_code == 200          # same IP, different student: not blocked
    finally:
        redis_client.delete_room(room_id)
