"""Every switch blocks its own routes, for every client, and lets go again; nothing else is touched."""

from __future__ import annotations

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.exam import ExamDirectory
from codeleaf.contracts.execution import Language
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.contracts.platform import PlatformControls
from codeleaf.services.platform_controls.domain import catalogue
from codeleaf.services.platform_controls.domain.routes import RULES, closed_by_maintenance

ROOM = "12345678901"
ACTOR = "root@example.com"


class Seated:
    """Exam and meeting where only ``inside`` has a seat."""

    def __init__(self) -> None:
        self.broken = False

    def _check(self, account_id: str) -> bool:
        if self.broken:
            raise ConnectionError("database down")
        return account_id == "inside"

    def is_participant_account(self, room_id: str, user_id: str) -> bool:
        return self._check(user_id)

    def is_mentor(self, room_id: str, user_id: str) -> bool:
        return False

    def is_member(self, room_id: str, account_id: str) -> bool:
        return self._check(account_id)


@pytest.fixture
def seats() -> Seated:
    return Seated()


@pytest.fixture
def harness(seats: Seated) -> Harness:
    return Harness(["platform_controls"], fakes={ExamDirectory: seats, MeetingAdmin: seats})


def controls(harness: Harness) -> PlatformControls:
    return harness.container.resolve(PlatformControls)


def switch(harness: Harness, key: str, enabled: bool, message: str = "") -> None:
    controls(harness).set_feature(key, enabled=enabled, message=message, actor=ACTOR)


def blocked(response) -> str:
    """The feature a response was refused for ("" when the request reached the routes)."""
    if response.status_code != 503:
        return ""
    error = response.json()["error"]
    return error["details"]["feature"] if error["code"] == "FEATURE_DISABLED" else ""


#: feature -> requests it covers. No routes are mounted for them here, so an open request answers 404.
REQUESTS = {
    "signup": [("/api/v1/auth/signup", {}), ("/api/v1/auth/signup/resend", {})],
    "signin": [("/api/v1/auth/sessions", {})],
    "code_runs": [("/api/v1/executions", {"language": "python"})],
    "code_runs_python": [("/api/v1/executions", {"language": "Python3"})],
    "code_runs_c": [("/api/v1/executions", {"language": "c"})],
    "code_runs_cpp": [("/api/v1/executions", {"language": "c++"})],
    "code_runs_java": [("/api/v1/executions", {"language": "java"})],
    "code_runs_javascript": [("/api/v1/executions", {"language": "js"})],
    "sql_playground": [("/api/v1/sql/queries", {})],
    "mongo_playground": [("/api/v1/mongo/queries", {})],
    "assistant": [("/api/v1/assistant/reviews", {}), ("/api/v1/assistant/edits", {})],
    "exam_create": [("/api/v1/exams", {})],
    "exam_join": [(f"/api/v1/exams/{ROOM}/participants", {})],
    "meeting_create": [("/api/v1/meetings", {}), ("/api/v1/meetings/reservations", {})],
    "meeting_join": [(f"/api/v1/meetings/{ROOM}/participants", {})],
}


def test_every_feature_of_the_catalogue_is_covered_by_a_case_and_a_rule() -> None:
    assert set(REQUESTS) == set(catalogue.BY_KEY)
    assert {rule.feature for rule in RULES} == {f.key for f in catalogue.FEATURES if not f.parent}
    assert {f.group for f in catalogue.FEATURES} == {key for key, _ in catalogue.GROUPS}
    assert all(catalogue.language_feature(language) in catalogue.BY_KEY for language in Language)


@pytest.mark.parametrize("feature", sorted(REQUESTS))
def test_a_switch_blocks_its_routes_only_and_releases_them(harness: Harness, feature: str) -> None:
    client = harness.login_as("outsider")
    for path, body in REQUESTS[feature]:
        assert client.post(path, json=body).status_code == 404   # reached the (absent) routes
    switch(harness, feature, False, "Back at noon.")
    for path, body in REQUESTS[feature]:
        response = client.post(path, json=body)
        assert response.status_code == 503 and blocked(response) == feature
        assert response.json()["error"]["message"] == "Back at noon."
        assert response.headers["cache-control"] == "no-store"
    for other, requests in REQUESTS.items():
        same_routes = {feature, other} == {"code_runs", other} or other == feature
        if not same_routes and not (feature.startswith("code_runs") and other == "code_runs"):
            assert all(blocked(client.post(path, json=body)) == "" for path, body in requests), other
    switch(harness, feature, True)
    assert all(client.post(path, json=body).status_code == 404 for path, body in REQUESTS[feature])


def test_a_language_switch_leaves_the_other_languages_and_the_body_intact() -> None:
    harness = Harness(["platform_controls", "execution", "jobs"])
    client = harness.anonymous()
    switch(harness, "code_runs_java", False)
    refused = client.post("/api/v1/executions", json={"language": "java", "source": "class A {}"})
    assert blocked(refused) == "code_runs_java" and "Java is paused" in refused.json()["error"]["message"]
    ran = client.post("/api/v1/executions", json={"language": "javascript", "source": "console.log(6 * 7)"})
    assert ran.status_code == 200 and ran.json()["stdout"].strip() == "42"   # the route still got the whole body
    # A body the gate cannot read is the route's to refuse.
    assert client.post("/api/v1/executions", content=b"{nope").status_code == 422
    # All runs off: every language, with the parent's message.
    switch(harness, "code_runs", False, "Runs are off.")
    assert client.post("/api/v1/executions", json={"language": "c", "source": ""}).json()["error"][
        "message"] == "Runs are off."
    assert client.get("/api/v1/executions/languages").status_code == 200


@pytest.mark.parametrize(("feature", "path"), [("exam_join", f"/api/v1/exams/{ROOM}/participants"),
                                               ("meeting_join", f"/api/v1/meetings/{ROOM}/participants")])
def test_people_already_inside_can_come_back_while_joining_is_paused(harness: Harness, seats: Seated, feature: str,
                                                                     path: str) -> None:
    switch(harness, feature, False)
    assert harness.login_as("inside").post(path, json={}).status_code == 404   # let through
    assert blocked(harness.login_as("outsider").post(path, json={})) == feature
    assert blocked(harness.anonymous().post(path, json={})) == feature
    seats.broken = True   # who is inside cannot be read: nobody is locked out of running work
    assert harness.login_as("outsider").post(path, json={}).status_code == 404


def test_maintenance_closes_everything_but_running_work_the_console_and_the_status(harness: Harness) -> None:
    controls(harness).set_maintenance(enabled=True, message="Upgrading.", include_running=False, actor=ACTOR)
    client, inside = harness.login_as("outsider"), harness.login_as("inside")
    for method, path in (("POST", "/api/v1/executions"), ("GET", "/api/v1/users/me"), ("GET", "/api/v1/exams"),
                         ("POST", "/api/v1/auth/signup"), ("POST", "/api/v1/exams"),
                         ("POST", f"/api/v1/exams/{ROOM}/start"), ("POST", "/api/v1/meetings/reservations"),
                         ("POST", f"/api/v1/exams/{ROOM}/participants")):
        response = client.request(method, path)
        assert blocked(response) == "maintenance", path
        assert response.json()["error"]["message"] == "Upgrading."
    for method, path in (("POST", f"/api/v1/exams/{ROOM}/submissions"), ("GET", f"/api/v1/exams/{ROOM}/status"),
                         ("GET", f"/api/v1/meetings/{ROOM}"), ("POST", f"/api/v1/exams/{ROOM}/participants"),
                         ("POST", f"/api/v1/meetings/{ROOM}/participants"), ("GET", "/api/v1/jobs/j1"),
                         ("POST", "/api/v1/webhooks/exam-timer"), ("GET", "/api/v1/auth/session"),
                         ("POST", "/api/v1/auth/sessions"),   # back into the exam after a crash
                         ("GET", "/api/v1/admin/overview")):
        assert blocked(inside.request(method, path)) == "", path
    assert client.get("/api/v1/health").status_code == 200
    assert client.get("/api/v1/platform/status").json()["maintenance"] == {
        "enabled": True, "includeRunning": False, "message": "Upgrading."}

    controls(harness).set_maintenance(enabled=True, message="", include_running=True, actor=ACTOR)
    assert blocked(inside.post(f"/api/v1/exams/{ROOM}/submissions")) == "maintenance"
    assert blocked(inside.post(f"/api/v1/meetings/{ROOM}/participants")) == "maintenance"
    assert blocked(client.post("/api/v1/auth/sessions")) == "maintenance"
    assert client.get("/api/v1/platform/status").json()["maintenance"]["message"] == catalogue.MAINTENANCE_MESSAGE
    assert client.post("/api/v1/webhooks/exam-timer").status_code == 404

    controls(harness).set_maintenance(enabled=True, message="", include_running=False, actor=ACTOR)
    switch(harness, "signin", False)   # the administrator's own switch still counts
    assert blocked(client.post("/api/v1/auth/sessions")) == "signin"

    controls(harness).set_maintenance(enabled=False, message="", include_running=False, actor=ACTOR)
    assert client.get("/api/v1/exams").status_code == 404


def test_maintenance_never_covers_pages_or_the_classic_shell() -> None:
    assert not closed_by_maintenance("GET", "/", include_running=True)
    assert not closed_by_maintenance("GET", "/api/platform/status", include_running=True)
