"""The console's control routes, through the classic API onto the real services."""

from __future__ import annotations

import re

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.exam import ExamAdmin
from codeleaf.contracts.identity import IdentityAdmin
from codeleaf.contracts.notification import Mailer
from codeleaf.services.admin.tests.fakes import ADMIN_EMAIL, ADMIN_PASSWORD, admin_env
from codeleaf.services.classic_api.routes.admin_control import ROUTES

API = "/api/admin"


def _sign_in(harness: Harness):
    client = harness.anonymous()
    body = client.post(f"{API}/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD}).json()
    client.headers["X-CSRF-Token"] = body["csrfToken"]
    return client


@pytest.fixture
def harness() -> Harness:
    return Harness(None, env=admin_env(), fake_identity=False)


@pytest.fixture
def admin(harness: Harness):
    return _sign_in(harness)


def _person(harness: Harness, admin, email: str) -> str:
    made = admin.post(f"{API}/users", json={"name": "Test Person", "email": email, "college": "Test College",
                                            "invite": False})
    assert made.status_code == 201, made.text
    return made.json()["user"]["id"]


def _exam(harness: Harness, admin) -> tuple[str, str]:
    """A live timed exam created by a real mentor, with one student in it: (room, student id)."""
    mentor, student = _person(harness, admin, "m@example.com"), _person(harness, admin, "s@example.com")
    people = {}
    for user_id, email in ((mentor, "m@example.com"), (student, "s@example.com")):
        people[user_id] = _browser(harness, email)
    room = people[mentor].post("/api/v1/exams", json={"title": "Midterm", "settings": {
        "timed": True, "durationMinutes": 30}}).json()["roomId"]
    question = {"id": "q1", "type": "mcq", "title": "Pick", "text": "2 + 2", "marks": 5,
                "mcq": {"options": ["3", "4"], "correctOptions": [1]}}
    assert people[mentor].put(f"/api/v1/exams/{room}/questions", json={"questions": [question]}).is_success
    assert admin.post(f"{API}/exams/{room}/start").json()["status"] == "live"
    joined = people[student].post(f"/api/v1/exams/{room}/participants",
                                  json={"name": "Asha Rao", "rollNo": "21A1", "branch": "cse"})
    assert joined.is_success, joined.text
    return room, admin.get(f"{API}/exams/{room}/participants").json()["items"][0]["studentId"]


def _browser(harness: Harness, email: str):
    """A signed-in browser of an account made by the administrator, who set its password by a reset link."""
    mailer = harness.container.resolve(Mailer)
    sent = []
    original = mailer.send
    mailer.send = sent.append
    try:
        harness.anonymous().post("/api/v1/auth/password/forgot", json={"email": email})
    finally:
        mailer.send = original
    token = re.search(r"\?reset=([A-Za-z0-9_\-%]+)", sent[-1].text).group(1)
    client = harness.anonymous()
    password = "correct horse battery"
    assert client.post("/api/v1/auth/password/reset", json={"token": token, "password": password,
                                                            "newPassword": password}).is_success
    assert client.post("/api/v1/auth/sessions", json={"email": email, "password": password}).is_success
    return client


def test_running_an_exam_end_to_end(harness: Harness, admin) -> None:
    room, student = _exam(harness, admin)
    exam = f"{API}/exams/{room}"
    edited = admin.patch(exam, json={"title": "Finals", "settings": {"maxFullscreenExits": 7}})
    assert edited.json()["title"] == "Finals"
    assert admin.post(f"{exam}/extend", json={"minutes": 20}).json()["settings"]["durationMinutes"] == 50
    assert admin.get(f"/api/exam/room/{room}/status").status_code == 401   # the console is not a member
    assert admin.put(f"{exam}/lock", json={"locked": True}).json()["lockedByMentor"] is True
    assert admin.post(f"{exam}/participants/{student}/submit").json()["finished"] is True
    assert admin.post(f"{exam}/participants/{student}/reinstate").json()["finished"] is False
    removed = admin.post(f"{exam}/participants/{student}/remove", json={"reason": "Phone"})
    assert removed.json()["removed"]["by"] == "admin"
    assert admin.get(f"{exam}/participants?state=removed").json()["total"] == 1
    writer = admin.get(f"{exam}/participants/{student}/submissions").json()["participant"]
    assert writer["name"] == "Asha Rao" and "@" in writer["account"]["email"]
    assert admin.get(f"{exam}/results").json()["items"][0]["rollNo"] == "21A1"
    refused = admin.patch(exam, json={"settings": {"timed": False}})
    assert refused.status_code == 422 and refused.json()["code"] == "VALIDATION_FAILED"
    assert refused.json()["details"] == {"fields": ["timed"]}
    assert admin.get(f"{exam}/control").json()["settings"]["maxFullscreenExits"] == 7
    events = admin.get(f"{API}/events?target={room}&limit=50").json()["items"]
    assert {"exam.start", "exam.started", "exam.update", "exam.extend", "exam.lock", "exam.participant_reinstated",
            "exam.remove_participant"} <= {e["action"] for e in events}
    results = admin.get(f"{API}/exports/exams/{room}/results.csv")
    assert results.headers["x-row-count"] == "1" and "Asha Rao" in results.text
    assert harness.container.resolve(ExamAdmin).exam_detail(room)


def test_switches_accounts_and_exports(harness: Harness, admin) -> None:
    user = _person(harness, admin, "new@example.com")
    twice = admin.post(f"{API}/users", json={"name": "Twice", "email": "new@example.com", "college": "Test College"})
    assert twice.status_code == 409 and twice.json()["code"]
    panel = admin.put(f"{API}/platform/features/signup", json={"enabled": False, "message": "Closed"}).json()
    assert next(f for f in panel["features"] if f["key"] == "signup")["enabled"] is False
    assert harness.anonymous().get("/api/platform/status").json()["disabledFeatures"][0]["feature"] == "signup"
    announced = admin.put(f"{API}/platform/announcement", json={"text": "Hello", "level": "warning"}).json()
    assert announced["announcement"]["state"] == "active"
    assert admin.delete(f"{API}/platform/announcement").json()["announcement"] is None
    page = admin.get(f"{API}/users?sort=email&verified=true&q=new").json()
    assert page["meta"]["matched"] == 1 and page["items"][0]["id"] == user
    bulk = admin.post(f"{API}/users/bulk", json={"action": "suspend", "userIds": [user]}).json()
    assert bulk == {"done": [user], "failed": []}
    assert harness.container.resolve(IdentityAdmin).user_detail(user).user.status == "suspended"
    assert admin.delete(f"{API}/users/{user}/sessions/000000000000").json() == {
        "error": "That session has already ended", "code": "NOT_FOUND"}
    pulse = admin.get(f"{API}/pulse").json()
    assert pulse["platform"]["disabledFeatures"] == ["signup"] and pulse["clusters"][0]["status"] == "memory"
    for name in ("users", "exams", "events", "requests"):
        export = admin.get(f"{API}/exports/{name}.csv")
        assert export.status_code == 200 and export.headers["content-type"].startswith("text/csv"), name
        assert "attachment" in export.headers["content-disposition"] and export.content.startswith(b"\xef\xbb\xbf")
    assert admin.get(f"{API}/exports/events.csv?source=moon").json()["code"] == "VALIDATION_FAILED"


def test_the_queue(admin) -> None:
    assert admin.post(f"{API}/jobs/nope/cancel").status_code == 404
    assert admin.post(f"{API}/jobs/bulk", json={"action": "retry"}).json() == {"count": 0}
    assert admin.post(f"{API}/jobs/purge", json={"olderThanHours": 1}).json() == {"purged": 0}


def test_every_route_needs_a_session_and_every_write_the_csrf_token(harness: Harness, admin) -> None:
    del admin.headers["X-CSRF-Token"]
    for method, path in ROUTES:
        url = API + path.format(key="signup", user_id="u1", session_id="s", room_id="12345678900", student_id="s1",
                                peer_id="p1", job_id="j1")
        body = {"enabled": True, "text": "x", "action": "cancel", "locked": True, "minutes": 1, "olderThanHours": 1,
                "name": "A", "email": "a@example.com", "college": "Test College", "userIds": ["u1"]}
        assert harness.anonymous().request(method, url, json=body).json()["code"] == "ADMIN_AUTH_REQUIRED", path
        if method != "GET":
            assert admin.request(method, url, json=body).json()["code"] == "ADMIN_CSRF_FAILED", path
    assert harness.anonymous().get(f"{API}/exports/users.csv").json()["code"] == "ADMIN_AUTH_REQUIRED"


def test_an_operator_cannot_act_above_their_role() -> None:
    operator = _sign_in(Harness(None, env=admin_env("operations_admin"), fake_identity=False))
    refused = operator.put(f"{API}/platform/maintenance", json={"enabled": True})
    assert refused.status_code == 403
    assert refused.json() == {"error": "Administrator permission denied", "code": "ADMIN_FORBIDDEN"}
