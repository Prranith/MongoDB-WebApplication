"""A paused feature answers the classic app with its code and the administrator's message, on every transport."""

from __future__ import annotations

import json

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.platform import PlatformControls

ROOM = "12345678901"
MESSAGE = "Paused until noon."

CASES = [
    ("signup", "/api/auth/register", {"name": "A", "email": "a@example.com", "password": "x", "college": "C"}),
    ("signup", "/api/auth/resend-verification", {"email": "a@example.com"}),
    ("signin", "/api/auth/login", {"email": "a@example.com", "password": "x"}),
    ("code_runs", "/api/sandbox/run", {"language": "python", "code": "print(1)"}),
    ("code_runs_python", "/api/sandbox/run", {"language": "python", "code": "print(1)"}),
    ("sql_playground", "/api/sql/run", {"query": "SELECT 1"}),
    ("mongo_playground", "/api/query", {"query": "db.a.find()"}),
    ("assistant", "/api/ai/editor-assist", {"language": "python", "code": "x"}),
    ("exam_create", "/api/exam/room/create", {"title": "T"}),
    ("exam_join", f"/api/exam/room/{ROOM}/join", {"name": "A", "rollNo": "1", "branch": "CS"}),
    ("meeting_create", "/api/meeting/create", {"roomTitle": "T"}),
    ("meeting_create", "/api/meeting/new-id", {}),
    ("meeting_join", "/api/meeting/join", {"roomId": ROOM, "peerId": "p1", "participantName": "A"}),
]


@pytest.fixture(scope="module")
def harness() -> Harness:
    return Harness(None, fake_identity=False)


def _set(harness: Harness, feature: str, enabled: bool) -> None:
    harness.container.resolve(PlatformControls).set_feature(feature, enabled=enabled, message=MESSAGE, actor="root")


@pytest.mark.parametrize(("feature", "path", "body"), CASES)
def test_a_paused_feature_answers_503_with_its_code_and_message(harness: Harness, feature: str, path: str,
                                                                body: dict) -> None:
    _set(harness, feature, False)
    try:
        response = harness.anonymous().post(path, json=body)
        assert response.status_code == 503, response.text
        assert response.json() == {"status": "error", "error": MESSAGE, "code": "FEATURE_DISABLED",
                                   "feature": feature}
    finally:
        _set(harness, feature, True)
    after = harness.anonymous().post(path, json=body)
    assert "FEATURE_DISABLED" not in after.text


@pytest.mark.parametrize(("feature", "path", "body"), [
    ("code_runs", "/api/sandbox/run", {"language": "python", "code": "print(1)"}),
    ("meeting_create", "/api/meeting/new-id", {}),
])
def test_a_streamed_answer_ends_with_the_refusal(harness: Harness, feature: str, path: str, body: dict) -> None:
    _set(harness, feature, False)
    try:
        response = harness.anonymous().post(path, json=body, headers={"accept": "application/x-ndjson"})
    finally:
        _set(harness, feature, True)
    last = json.loads(response.text.strip().splitlines()[-1])
    assert last["type"] == "result" and last["httpStatus"] == 503
    assert last["data"]["code"] == "FEATURE_DISABLED" and last["data"]["error"] == MESSAGE


def test_maintenance_and_the_status_route(harness: Harness) -> None:
    controls, client = harness.container.resolve(PlatformControls), harness.anonymous()
    quiet = client.get("/api/platform/status")
    assert quiet.json()["disabledFeatures"] == [] and "s-maxage=15" in quiet.headers["cache-control"]
    controls.set_maintenance(enabled=True, message=MESSAGE, include_running=True, actor="root")
    try:
        assert client.get("/api/exam/room/" + ROOM + "/status").json()["code"] == "FEATURE_DISABLED"
        room = client.post("/api/exam/new-room-id", headers={"accept": "application/x-ndjson"})
        assert json.loads(room.text.strip().splitlines()[-1])["data"]["feature"] == "maintenance"
        assert client.get("/api/auth/me").json()["authenticated"] is False   # the page can still load
        assert client.get("/api/platform/status").json()["maintenance"]["message"] == MESSAGE
    finally:
        controls.set_maintenance(enabled=False, message="", include_running=False, actor="root")


def test_without_platform_controls_everything_is_on() -> None:
    client = Harness(["classic_api"]).anonymous()
    assert client.get("/api/platform/status").json()["status"] == "ok"
