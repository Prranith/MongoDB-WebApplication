"""Platform switches, accounts, exams, meetings and the queue: every change is guarded and audited."""

from __future__ import annotations

from typing import Any

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.events import UserDeleted
from codeleaf.contracts.exam import ExamOperations
from codeleaf.contracts.identity import IdentityAdmin
from codeleaf.contracts.jobs import JobsAdmin
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.services.admin.tests.fakes import ADMIN_EMAIL, Console, FakeExamDesk, console, control_fakes

V1 = "/api/v1/admin"
ROOM = FakeExamDesk.ROOM
STUDENT = f"/exams/{ROOM}/participants/s1"

#: (method, path, body, action in the audit trail, target)
OPERATOR_WRITES: list[tuple[str, str, Any, str, str]] = [
    ("PUT", "/platform/announcement", {"text": "Maintenance at 18:00"}, "platform.announcement", "announcement"),
    ("DELETE", "/platform/announcement", None, "platform.announcement_clear", "announcement"),
    ("POST", "/users", {"name": "New", "email": "new@example.com", "college": "C"}, "user.create", "new@example.com"),
    ("POST", "/users/bulk", {"action": "suspend", "userIds": ["u1"]}, "user.set_status", "u1"),
    ("POST", "/users/bulk", {"action": "sign_out", "userIds": ["u1"]}, "user.revoke_sessions", "u1"),
    ("PATCH", "/users/u1", {"name": "Renamed"}, "user.update", "u1"),
    ("POST", "/users/u1/password-reset", None, "user.password_reset", "u1"),
    ("DELETE", "/users/u1/sessions/abcdefabcdef", None, "user.revoke_session", "u1"),
    ("PATCH", f"/exams/{ROOM}", {"title": "Finals"}, "exam.update", ROOM),
    ("PUT", f"/exams/{ROOM}/schedule", {"startAt": "2026-12-30T10:00:00Z", "confirmed": True}, "exam.schedule", ROOM),
    ("POST", f"/exams/{ROOM}/start", None, "exam.start", ROOM),
    ("POST", f"/exams/{ROOM}/extend", {"minutes": 10}, "exam.extend", ROOM),
    ("PUT", f"/exams/{ROOM}/lock", {"locked": True}, "exam.lock", ROOM),
    ("POST", f"{STUDENT}/remove", {"reason": "Phone"}, "exam.remove_participant", ROOM),
    ("POST", f"{STUDENT}/reinstate", None, "exam.reinstate_participant", ROOM),
    ("POST", f"{STUDENT}/submit", None, "exam.submit_for_participant", ROOM),
    ("POST", "/meetings/22222222222/participants/p1/remove", {"barAccount": True}, "meeting.remove_participant",
     "22222222222"),
    ("POST", "/jobs/job_2/cancel", None, "job.cancel", "job_2"),
    ("POST", "/jobs/bulk", {"action": "retry", "ids": ["job_1"]}, "job.retry", "job_1"),
    ("POST", "/jobs/bulk", {"action": "cancel", "kind": "exam.grade"}, "queue.cancel_all", "exam.grade"),
]
SUPER_WRITES: list[tuple[str, str, Any, str, str]] = [
    ("PUT", "/platform/features/exam_join", {"enabled": False, "message": "Back soon"}, "platform.feature",
     "exam_join"),
    ("PUT", "/platform/maintenance", {"enabled": True, "includeRunning": True}, "platform.maintenance", "maintenance"),
    ("POST", "/jobs/purge", {"olderThanHours": 24}, "queue.purge", "queue"),
]


def _console(role: str = "super_admin") -> tuple[Harness, Console, dict[type, Any]]:
    fakes = control_fakes()
    fakes[JobsAdmin].jobs["job_2"] = {"id": "job_2", "kind": "exam.grade", "state": "queued"}
    harness = console(role=role, fakes=fakes, services=("admin", "platform_controls"))
    return harness, Console(harness), fakes


def _audit(harness: Harness) -> list[dict]:
    return list(harness.mongo.database("codeleaf_admin")["audit_events"].find({}, {"_id": 0}))


@pytest.mark.parametrize(("method", "path", "body", "action", "target"), OPERATOR_WRITES)
def test_an_operator_may_and_every_change_is_audited(method: str, path: str, body: Any, action: str,
                                                     target: str) -> None:
    harness, admin, _ = _console("operations_admin")
    response = admin.write(method, V1 + path, json=body)
    assert response.is_success, response.text
    entry = _audit(harness)[-1]
    assert (entry["adminEmail"], entry["role"], entry["action"], entry["target"], entry["outcome"]) == (
        ADMIN_EMAIL, "operations_admin", action, target, "success")


@pytest.mark.parametrize(("method", "path", "body", "action", "target"), SUPER_WRITES)
def test_platform_wide_changes_need_the_super_admin(method: str, path: str, body: Any, action: str,
                                                    target: str) -> None:
    harness, operator, _ = _console("operations_admin")
    refused = operator.write(method, V1 + path, json=body)
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "ADMIN_FORBIDDEN"
    assert _audit(harness)[-1]["action"] == "access.denied" and _audit(harness)[-1]["outcome"] == "denied"
    harness, root, _ = _console()
    assert root.write(method, V1 + path, json=body).is_success
    entry = _audit(harness)[-1]
    assert (entry["action"], entry["target"], entry["outcome"]) == (action, target, "success")


@pytest.mark.parametrize("role", ["support_admin", "auditor"])
def test_read_only_roles_cannot_change_or_export(role: str) -> None:
    harness, admin, _ = _console(role)
    for method, path, body, *_ in [*OPERATOR_WRITES, *SUPER_WRITES]:
        assert admin.write(method, V1 + path, json=body).status_code == 403, path
    for name in ("users", "exams", "events", "requests"):
        assert admin.get(f"{V1}/exports/{name}.csv").status_code == 403
    for path in ("/platform", "/pulse", "/events", f"/exams/{ROOM}/control", f"/exams/{ROOM}/participants",
                 f"{STUDENT}/submissions", f"/exams/{ROOM}/results", "/users/u1/sessions",
                 "/meetings/22222222222/events"):
        assert admin.get(V1 + path).status_code == 200, path


def test_every_change_needs_the_csrf_token_and_a_session() -> None:
    harness, admin, _ = _console()
    for method, path, body, *_ in [*OPERATOR_WRITES, *SUPER_WRITES]:
        refused = admin.client.request(method, V1 + path, json=body)
        assert (refused.status_code, refused.json()["error"]["code"]) == (403, "ADMIN_CSRF_FAILED"), path
        assert harness.anonymous().request(method, V1 + path, json=body).status_code == 401, path
    for path in ("/platform", "/pulse", "/events", "/exports/users.csv", f"/exams/{ROOM}/results"):
        assert harness.anonymous().get(V1 + path).status_code == 401, path


def test_switches_record_before_and_after_and_answer_with_the_panel() -> None:
    harness, admin, _ = _console()
    panel = admin.write("PUT", f"{V1}/platform/features/exam_join",
                        json={"enabled": False, "message": "Back at noon"}).json()
    row = next(f for f in panel["features"] if f["key"] == "exam_join")
    assert row["enabled"] is False and row["message"] == "Back at noon" and row["updatedBy"] == ADMIN_EMAIL
    metadata = _audit(harness)[-1]["metadata"]
    assert metadata["before"] == {"enabled": True, "message": ""}
    assert metadata["after"] == {"enabled": False, "message": "Back at noon"}
    assert admin.write("PUT", f"{V1}/platform/features/nope", json={"enabled": False}).status_code == 404
    assert _audit(harness)[-1]["outcome"] == "failed"
    pulse = admin.get(f"{V1}/pulse").json()
    assert pulse["platform"]["disabledFeatures"] == ["exam_join"] and pulse["platform"]["maintenance"] is False


@pytest.mark.parametrize(("method", "path", "body"), [
    ("PUT", "/platform/features/exam_join", {"enabled": False, "message": "x" * 301}),
    ("PUT", "/platform/announcement", {"text": ""}),
    ("PUT", "/platform/announcement", {"text": "Hi", "level": "loud"}),
    ("PUT", "/platform/announcement", {"text": "Hi", "endsAt": "2020-01-01T00:00:00Z"}),
    ("PATCH", "/users/u1", {}),
    ("POST", "/users/bulk", {"action": "delete", "userIds": ["u1"]}),
    ("POST", "/users/bulk", {"action": "suspend", "userIds": []}),
    ("POST", "/users/bulk", {"action": "suspend", "userIds": [str(i) for i in range(101)]}),
    ("PATCH", f"/exams/{ROOM}", {}),
    ("PATCH", f"/exams/{ROOM}", {"title": "x" * 121, "settings": {"maxFullscreenExits": 3}}),
    ("PATCH", f"/exams/{ROOM}", {"settings": {"durationMinutes": 900}}),
    ("POST", f"/exams/{ROOM}/extend", {"minutes": 0}),
    ("POST", "/jobs/bulk", {"action": "retry", "limit": 501}),
    ("POST", "/jobs/purge", {"olderThanHours": -1}),
    ("POST", "/jobs/purge", {"olderThanHours": 1, "states": ["running"]}),
])
def test_invalid_input_changes_nothing(method: str, path: str, body: Any) -> None:
    _, admin, fakes = _console()
    assert admin.write(method, V1 + path, json=body).status_code == 422
    assert fakes[ExamOperations].calls == [] and fakes[JobsAdmin].bulk_calls == []


def test_accounts_are_created_edited_and_signed_out() -> None:
    harness, admin, fakes = _console()
    made = admin.write("POST", f"{V1}/users", json={"name": "New", "email": "new@example.com", "college": "C"})
    assert made.status_code == 201 and made.json()["invited"] is True and made.json()["user"]["id"] == "new"
    again = admin.write("POST", f"{V1}/users", json={"name": "New", "email": "new@example.com", "college": "C"})
    assert again.status_code == 409
    edited = admin.write("PATCH", f"{V1}/users/u1", json={"college": "Other", "emailVerified": False}).json()
    assert edited["college"] == "Other" and edited["emailVerified"] is False
    assert _audit(harness)[-1]["metadata"]["after"] == {"college": "Other", "email_verified": False}
    assert admin.write("POST", f"{V1}/users/u1/password-reset").json() == {"sentTo": "u1@example.com"}
    assert admin.write("DELETE", f"{V1}/users/u1/sessions/000000000000").status_code == 404
    sessions = admin.get(f"{V1}/users/u1/sessions")
    assert len(sessions.json()["items"]) == 1 and "leak" not in sessions.text
    assert fakes[IdentityAdmin].users["u1"].name == "User 1"


def test_bulk_changes_report_each_refusal_and_go_on() -> None:
    harness, admin, fakes = _console()
    body = admin.write("POST", f"{V1}/users/bulk",
                       json={"action": "suspend", "userIds": ["u1", "ghost", "u2", "u1"]}).json()
    assert body["done"] == ["u1", "u2"] and body["failed"][0]["id"] == "ghost"
    assert [fakes[IdentityAdmin].users[u].status for u in ("u1", "u2", "u3")] == ["suspended", "suspended", "active"]
    outcomes = [(e["target"], e["outcome"]) for e in _audit(harness) if e["action"] == "user.set_status"]
    assert outcomes == [("u1", "success"), ("ghost", "failed"), ("u2", "success")]


def test_exam_changes_record_what_changed() -> None:
    harness, admin, fakes = _console()
    admin.write("PATCH", f"{V1}/exams/{ROOM}", json={"title": " Finals ", "settings": {"maxFullscreenExits": 9}})
    assert _audit(harness)[-1]["metadata"] == {"before": {"title": "Exam 0", "maxFullscreenExits": None},
                                               "after": {"title": "Finals", "maxFullscreenExits": 9}}
    admin.write("POST", f"{V1}/exams/{ROOM}/extend", json={"minutes": 15})
    metadata = _audit(harness)[-1]["metadata"]
    assert metadata["minutes"] == 15 and metadata["after"]["durationMinutes"] == 75
    admin.write("POST", f"{V1}{STUDENT}/remove", json={"reason": "Phone", "keepScore": False})
    metadata = _audit(harness)[-1]["metadata"]
    assert metadata["studentId"] == "s1" and metadata["before"] == {"removed": None}
    assert metadata["after"]["removed"] == {"reason": "Phone", "keepScore": False}
    missing = admin.write("POST", f"{V1}/exams/99999999999/start")
    assert missing.status_code == 404 and _audit(harness)[-1]["outcome"] == "failed"
    page = admin.get(f"{V1}/exams/{ROOM}/participants?state=flagged&q=as&sort=name&limit=5").json()
    assert page["total"] == 1
    assert fakes[ExamOperations].calls[-1] == ("participants", {"state": "flagged", "query": "as", "sort": "name",
                                                                "page": 1, "limit": 5})


def test_meeting_participants_and_events() -> None:
    harness, admin, fakes = _console()
    path = f"{V1}/meetings/22222222222"
    assert admin.write("POST", f"{path}/participants/p1/remove", json={"barAccount": True}).status_code == 204
    assert fakes[MeetingAdmin].calls[-1] == ("remove_participant", "22222222222", "p1", True, ADMIN_EMAIL)
    assert _audit(harness)[-1]["metadata"] == {"peerId": "p1", "name": "Pat", "accountId": "u1", "barAccount": True}
    assert admin.write("POST", f"{path}/participants/p9/remove", json={}).status_code == 404
    assert len(admin.get(f"{path}/events").json()["items"]) == 1
    assert admin.get(f"{path}/events?kind=hand").json() == {"items": [], "counts": {"chat": 1}}


def test_queue_changes() -> None:
    _, admin, fakes = _console()
    assert admin.write("POST", f"{V1}/jobs/job_1/cancel").json()["error"]["code"] == "JOB_NOT_CANCELLABLE"
    body = admin.write("POST", f"{V1}/jobs/bulk", json={"action": "cancel", "ids": ["job_1", "job_2"]}).json()
    assert body["done"] == ["job_2"] and body["failed"][0]["code"] == "JOB_NOT_CANCELLABLE"
    assert admin.write("POST", f"{V1}/jobs/bulk", json={"action": "retry"}).json() == {"count": 3}
    assert admin.write("POST", f"{V1}/jobs/purge", json={"olderThanHours": 24}).json() == {"purged": 7}
    assert fakes[JobsAdmin].bulk_calls[0] == ("retry", "", 100, ADMIN_EMAIL)
    assert fakes[JobsAdmin].bulk_calls[1][2] == ("done", "superseded")


def test_sections_without_their_service_answer_503() -> None:
    admin = Console(console())
    for path, service in (("/platform", "platform_controls"), (f"/exams/{ROOM}/control", "exam"),
                          ("/users/u1/sessions", "identity")):
        response = admin.get(V1 + path)
        assert response.status_code == 503 and response.json()["error"]["details"] == {"service": service}
    assert admin.get(f"{V1}/pulse").status_code == 200 and admin.get(f"{V1}/events").status_code == 200


def test_a_deleted_account_leaves_no_name_or_email_in_the_audit_trail() -> None:
    harness = console(fakes=control_fakes())
    admin = Console(harness)
    for method, path, body in (
            ("POST", "/users", {"name": "Asha Rao", "email": "Asha@example.com", "college": "C"}),
            ("POST", "/users", {"name": "Asha Rao", "email": "asha@example.com", "college": "C"}),   # taken: refused
            ("PATCH", "/users/new", {"name": "Asha R"}), ("PATCH", "/users/u1", {"name": "Someone else"}),
            ("POST", "/meetings/22222222222/participants/p1/remove", {}), ("POST", f"{STUDENT}/submit", None),
            ("POST", f"{STUDENT}/remove", {"reason": "Pat cheated", "keepScore": True}),
            ("POST", f"{STUDENT}/reinstate", None)):
        admin.write(method, V1 + path, json=body)
    for query in ("users.csv?q=Asha@Example.com", "events.csv?actor=asha@example.com",
                  "events.csv?target=Asha@example.com", "users.csv?q=u1@example.com"):
        assert admin.get(f"{V1}/exports/{query}").status_code == 200
    harness.events.publish(UserDeleted(user_id="new", email="asha@example.com"))
    kept = _audit(harness)
    assert "asha" not in str([e for e in kept if "exam" not in e["action"]]).lower()
    assert [e["target"] for e in kept if e["action"] == "user.create"] == ["new", "new"]
    assert next(e for e in kept if e["action"] == "user.update" and e["target"] == "new")["metadata"] == {
        "fields": ["name"]}
    assert "Someone else" in str(kept) and "Pat cheated" in str(kept)   # other people keep their entries
    assert [e["metadata"]["filters"] for e in kept if e["action"] == "export.users"] == [
        {"sort": "newest"}, {"q": "u1@example.com", "sort": "newest"}]

    harness.events.publish(UserDeleted(user_id="u1", email="u1@example.com"))   # removed from the call and the exam
    left = _audit(harness)
    assert not [name for name in ("Someone else", "Pat", "Asha", "u1@") if name in str(left)]
    removal = next(e for e in left if e["action"] == "exam.remove_participant")
    assert removal["metadata"]["after"]["removed"] == {"keepScore": True}   # what was done stays
