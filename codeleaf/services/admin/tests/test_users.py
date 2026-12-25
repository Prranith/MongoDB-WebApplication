from __future__ import annotations

from codeleaf.common.telemetry import RequestLog
from codeleaf.contracts.exam import ExamAdmin
from codeleaf.contracts.identity import IdentityAdmin
from codeleaf.services.admin.tests.fakes import Console, FakeIdentityAdmin, all_fakes, console

USERS = "/api/v1/admin/users"


def _audit(harness) -> list[dict]:
    return list(harness.mongo.database("codeleaf_admin")["audit_events"].find({}, {"_id": 0}))


def test_lists_users_as_a_standard_page() -> None:
    harness = console(fakes=all_fakes())
    body = Console(harness).get(f"{USERS}?q=example&limit=2").json()

    assert [u["id"] for u in body["items"]] == ["u1", "u2"]
    assert body["nextCursor"] == "next" and body["total"] == 3
    assert body["items"][0]["createdAt"] == "2026-12-02T09:00:00Z"


def test_rejects_an_unknown_status_filter() -> None:
    harness = console(fakes=all_fakes())
    response = Console(harness).get(f"{USERS}?status=banned")

    assert response.status_code == 422


def test_user_detail_gathers_every_service_without_secrets() -> None:
    harness = console(fakes=all_fakes())
    harness.container.resolve(RequestLog).record(method="GET", path="/api/v1/x", route="/api/v1/x", status=200,
                                                 duration_ms=3, subject="user:u1", correlation_id="c1")
    response = Console(harness).get(f"{USERS}/u1")

    assert response.status_code == 200
    body = response.json()
    assert body["user"]["email"] == "u1@example.com"
    assert body["examsHosted"] == [{"roomId": "12345678900", "createdAt": "2026-12-01T09:00:00Z"}]
    assert body["meetings"] == [{"roomId": "22222222222"}]
    assert [a["path"] for a in body["activity"] if a["subject"] == "user:u1"] == ["/api/v1/x"]
    assert "leak" not in response.text


def test_user_detail_degrades_when_exams_are_not_enabled() -> None:
    harness = console(fakes={IdentityAdmin: FakeIdentityAdmin()})
    body = Console(harness).get(f"{USERS}/u1").json()

    assert body["examsHosted"] is None and body["meetings"] is None


def test_unknown_user_is_not_found() -> None:
    harness = console(fakes=all_fakes())

    assert Console(harness).get(f"{USERS}/nobody").status_code == 404


def test_revoking_sessions_reports_the_count_and_is_audited() -> None:
    harness = console(fakes=all_fakes())
    response = Console(harness).write("POST", f"{USERS}/u1/sessions/revoke")

    assert response.json() == {"revoked": 2}
    entry = _audit(harness)[-1]
    assert (entry["action"], entry["target"], entry["metadata"]) == ("user.revoke_sessions", "u1", {"sessions": 2})


def test_suspending_a_user_also_signs_them_out() -> None:
    fakes = all_fakes()
    identity: FakeIdentityAdmin = fakes[IdentityAdmin]
    harness = console(fakes=fakes)
    response = Console(harness).write("PUT", f"{USERS}/u2/status", json={"status": "suspended"})

    assert response.status_code == 200
    assert response.json()["status"] == "suspended"
    assert identity.sessions["u2"] == 0


def test_invalid_status_is_rejected() -> None:
    harness = console(fakes=all_fakes())
    response = Console(harness).write("PUT", f"{USERS}/u2/status", json={"status": "banned"})

    assert response.status_code == 422


def test_deleting_a_user_is_audited_including_failures() -> None:
    harness = console(fakes=all_fakes())
    admin = Console(harness)

    assert admin.write("DELETE", f"{USERS}/u3").status_code == 204
    assert admin.write("DELETE", f"{USERS}/u3").status_code == 404
    outcomes = [(e["action"], e["outcome"]) for e in _audit(harness) if e["action"] == "user.delete"]
    assert outcomes == [("user.delete", "success"), ("user.delete", "failed")]


def test_operations_admin_may_write() -> None:
    harness = console(role="operations_admin", fakes={**all_fakes(), ExamAdmin: all_fakes()[ExamAdmin]})

    assert Console(harness).write("DELETE", f"{USERS}/u1").status_code == 204
