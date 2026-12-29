from __future__ import annotations

from datetime import datetime

from codeleaf.contracts.exam import ExamAdmin
from codeleaf.contracts.identity import IdentityAdmin
from codeleaf.contracts.jobs import JobsAdmin
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.services.admin.application.people import RETRY_SECONDS
from codeleaf.services.admin.tests.fakes import Console, all_fakes, console

EXAMS = "/api/v1/admin/exams"


def _setup():
    fakes = all_fakes()
    harness = console(fakes=fakes)
    return fakes, harness, Console(harness)


def test_exam_list_pages_by_creation_time() -> None:
    fakes, _, admin = _setup()
    first = admin.get(f"{EXAMS}?limit=2").json()

    assert [e["title"] for e in first["items"]] == ["Exam 0", "Exam 1"]
    assert "hostToken" not in first["items"][0]
    second = admin.get(f"{EXAMS}?limit=2&cursor={first['nextCursor']}").json()
    assert [e["title"] for e in second["items"]] == ["Exam 2", "Exam 3"]
    # The collaborator receives a real datetime, never a string to compare.
    before = fakes[ExamAdmin].calls[-1][2]
    assert isinstance(before, datetime) and before.tzinfo is not None


def test_exam_list_accepts_an_iso_before_and_rejects_garbage() -> None:
    _, _, admin = _setup()

    assert len(admin.get(f"{EXAMS}?before=2026-12-01T07:30:00Z").json()["items"]) == 3
    assert admin.get(f"{EXAMS}?before=yesterday").status_code == 422
    assert admin.get(f"{EXAMS}?status=paused").status_code == 422


def test_exam_detail_normalises_the_room_number() -> None:
    fakes, _, admin = _setup()
    response = admin.get(f"{EXAMS}/123 4567 8900?page=2&limit=500&q=ann")

    assert response.status_code == 200
    assert response.json()["startedAt"] == "2026-12-01T09:00:00Z"
    assert fakes[ExamAdmin].calls[-1] == ("exam_detail", "12345678900", 2, 100, "ann")
    assert admin.get(f"{EXAMS}/99999999999").status_code == 404


def test_ending_and_purging_exams_pass_the_admin_and_are_audited() -> None:
    fakes, harness, admin = _setup()

    assert admin.write("POST", f"{EXAMS}/12345678901/end").json() == {"roomId": "12345678901", "status": "ended"}
    assert admin.write("DELETE", f"{EXAMS}/12345678901").status_code == 204
    assert admin.write("POST", f"{EXAMS}/12345678901/end").status_code == 404
    assert ("force_end", "12345678901", "ops@example.com") in fakes[ExamAdmin].calls
    audit = [(e["action"], e["outcome"])
             for e in harness.mongo.database("codeleaf_admin")["audit_events"].find().sort("createdAt", 1)
             if e["action"].startswith("exam.")]
    assert audit == [("exam.end", "success"), ("exam.purge", "success"), ("exam.end", "failed")]


def test_meetings_list_detail_and_close() -> None:
    fakes, _, admin = _setup()

    listed = admin.get("/api/v1/admin/meetings").json()
    assert listed["items"][0]["activeAt"] == "2026-12-01T09:00:00Z" and listed["nextCursor"] is None
    assert admin.get("/api/v1/admin/meetings/222-2222-2222").json()["title"] == "Standup"
    assert admin.get("/api/v1/admin/meetings/33333333333").status_code == 404
    assert admin.write("POST", "/api/v1/admin/meetings/22222222222/close").status_code == 204
    assert fakes[MeetingAdmin].closed == [("22222222222", "ops@example.com")]
    assert admin.write("DELETE", "/api/v1/admin/meetings/22222222222").status_code == 204
    assert fakes[MeetingAdmin].deleted == [("22222222222", "ops@example.com")]


def test_rooms_name_their_people_with_one_lookup_for_all() -> None:
    fakes, _, admin = _setup()
    for i, exam in enumerate(fakes[ExamAdmin].exams):
        exam["mentorId"] = f"u{i % 4}"   # u0 has no account
    identity = fakes[IdentityAdmin]
    listed = admin.get(EXAMS).json()["items"]
    assert [(e["mentor"] or {}).get("email") for e in listed] == [
        None, "u1@example.com", "u2@example.com", "u3@example.com", None]
    assert [set(c[1]) for c in identity.calls if c[0] == "account_activity"] == [{"u0", "u1", "u2", "u3"}]

    fakes[MeetingAdmin].meetings[0]["ownerAccountId"] = "u2"
    room = admin.get("/api/v1/admin/meetings/22222222222").json()
    assert room["owner"]["name"] == "User 2" and room["participants"][0]["account"]["name"] == "User 1"
    assert admin.get("/api/v1/admin/meetings").json()["items"][0]["owner"]["name"] == "User 2"
    assert admin.get(f"{EXAMS}/12345678900/jobs").json()["items"][0]["user"]["email"] == "u1@example.com"


def test_names_that_could_not_be_read_are_asked_for_again_soon(monkeypatch) -> None:
    fakes, harness, admin = _setup()
    fakes[ExamAdmin].exams[0]["mentorId"] = "u1"
    identity, asked, healthy = fakes[IdentityAdmin], [], fakes[IdentityAdmin].account_activity

    def down(user_ids: list[str]) -> dict:
        asked.append(user_ids)
        raise ConnectionError("cluster hiccup")

    def mentor() -> dict | None:
        return next(e["mentor"] for e in admin.get(EXAMS).json()["items"] if e["mentorId"] == "u1")

    monkeypatch.setattr(identity, "account_activity", down)
    assert mentor() is None and mentor() is None
    assert len(asked) == 1   # the second list did not wait for the dead database again
    monkeypatch.setattr(identity, "account_activity", healthy)
    harness.clock.advance(RETRY_SECONDS)
    assert mentor()["email"] == "u1@example.com"


def test_jobs_listing_stats_detail_and_retry() -> None:
    fakes, _, admin = _setup()

    assert admin.get("/api/v1/admin/jobs?state=failed").json()["items"][0]["id"] == "job_1"
    assert admin.get("/api/v1/admin/jobs?state=broken").status_code == 422
    assert admin.get("/api/v1/admin/jobs/stats?window=600").json()["windowSeconds"] == 600
    assert admin.get("/api/v1/admin/jobs/job_1").json()["kind"] == "exam.grade"
    assert admin.get("/api/v1/admin/jobs/job_9").status_code == 404
    retried = admin.write("POST", "/api/v1/admin/jobs/job_1/retry").json()
    assert retried["state"] == "queued" and retried["retriedBy"] == "ops@example.com"


def test_queue_settings_read_and_patch() -> None:
    fakes, _, admin = _setup()

    assert admin.get("/api/v1/admin/queue/settings").json() == {"slots": 4}
    assert admin.write("PATCH", "/api/v1/admin/queue/settings", json={"slots": 6}).json() == {"slots": 6}
    assert fakes[JobsAdmin].updates == [({"slots": 6}, "ops@example.com")]
    assert admin.write("PATCH", "/api/v1/admin/queue/settings", json={"slots": "x"}).status_code == 422
    assert admin.write("PATCH", "/api/v1/admin/queue/settings", json={}).status_code == 422
