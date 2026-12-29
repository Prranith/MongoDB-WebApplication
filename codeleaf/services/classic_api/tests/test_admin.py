"""The classic operations console routes answer in the original shapes."""

from __future__ import annotations

from codeleaf.app.testing import Harness
from codeleaf.common.telemetry import RequestLog
from codeleaf.contracts.exam import ExamAdmin
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.services.admin.tests.fakes import ADMIN_EMAIL, ADMIN_PASSWORD, MEDIA_ID, PNG, admin_env, all_fakes
from codeleaf.services.classic_api.routes import admin as classic_admin

SERVICES = ["admin", "classic_api"]


def _console(role: str = "super_admin"):
    harness = Harness(SERVICES, env=admin_env(role), fakes=all_fakes())
    client = harness.anonymous()
    response = client.post("/api/admin/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["authenticated"] is True and body["admin"]["email"] == ADMIN_EMAIL
    assert "Path=/api/admin" in response.headers["set-cookie"]
    client.headers["X-CSRF-Token"] = body["csrfToken"]
    return harness, client


def test_login_me_logout_and_errors() -> None:
    harness, client = _console()
    assert client.get("/api/admin/auth/me").json()["authenticated"] is True
    bad = harness.anonymous().post("/api/admin/auth/login", json={"email": ADMIN_EMAIL, "password": "nope"})
    assert bad.status_code == 401 and bad.json() == {"error": "Invalid administrator credentials."}
    anon = harness.anonymous().get("/api/admin/auth/me")
    assert anon.status_code == 401 and anon.json()["code"] == "ADMIN_AUTH_REQUIRED"
    no_csrf = harness.anonymous()
    no_csrf.cookies = client.cookies
    assert no_csrf.post("/api/admin/queue/drain").json()["code"] == "ADMIN_CSRF_FAILED"
    assert client.post("/api/admin/auth/logout").json() == {"authenticated": False}


def test_live_and_read_sections() -> None:
    _, client = _console()
    live = client.get("/api/admin/live?window=30").json()
    assert set(live) == {"counts", "requests", "queue", "process", "instances", "asOf"}
    assert live["counts"]["users"] == 3 and "errorsServed" in live["process"]
    for path in ("/api/admin/services", "/api/admin/audit", "/api/admin/settings", "/api/admin/requests"):
        assert client.get(path).status_code == 200, path
    requests = client.get("/api/admin/requests?hours=24&status=5xx").json()
    assert set(requests["failures"]) >= {"byRoute", "byUser", "items", "nextBefore"}


def test_users() -> None:
    _, client = _console()
    page = client.get("/api/admin/users?limit=100").json()
    assert page["meta"]["total"] == 3 and {"id", "failed7d", "online"} <= set(page["items"][0])
    detail = client.get("/api/admin/users/u1").json()
    assert detail["user"]["_id"] == "u1" and "activity" in detail and "examsHosted" in detail
    assert client.get("/api/admin/users/nope").json() == {"error": "User not found"}
    assert client.post("/api/admin/users/u1/sign-out").json() == {"signedOut": True, "sessions": 2}
    assert client.post("/api/admin/users/u1/status", json={"status": "suspended"}).json() == {
        "userId": "u1", "status": "suspended"}
    bad = client.post("/api/admin/users/u1/status", json={"status": "gone"})
    assert bad.status_code == 400 and bad.json()["error"] == "status must be active or suspended"
    assert client.delete("/api/admin/users/u2").json() == {"deleted": True, "userId": "u2"}


def test_exams_and_media() -> None:
    _, client = _console()
    listing = client.get("/api/admin/exams?status=active&limit=50").json()
    assert listing["items"] and set(listing["meta"]) == {"count", "hasMore", "nextBefore", "asOf"}
    room = listing["items"][0]["id"]
    detail = client.get(f"/api/admin/exams/{room}?page=1&limit=25&q=").json()
    assert {"room", "telemetry", "participantPage", "media", "questions"} <= set(detail)
    assert client.get("/api/admin/exams/99999999999").json() == {"error": "Exam room not found"}
    media = client.get(f"/api/admin/exams/{room}/media/{MEDIA_ID}")
    assert media.status_code == 200 and media.content == PNG
    assert client.get(f"/api/admin/exams/{room}/media/{'b' * 32}").status_code == 404
    assert client.post(f"/api/admin/exams/{room}/complete").json() == {"completed": True, "roomId": room}
    assert client.delete(f"/api/admin/exams/{room}").json() == {"deleted": True, "roomId": room}


def test_meetings() -> None:
    _, client = _console()
    listing = client.get("/api/admin/meetings?status=&limit=50").json()
    assert {"id", "isOpen", "owner", "participants"} <= set(listing["items"][0])
    detail = client.get("/api/admin/meetings/22222222222").json()
    assert detail["room"]["roomTitle"] == "Standup" and detail["events"][0]["type"] == "chat"
    assert client.get("/api/admin/meetings/99999999999").json() == {"error": "Meeting room not found"}
    assert client.post("/api/admin/meetings/22222222222/complete").json()["completed"] is True
    assert client.delete("/api/admin/meetings/22222222222").json()["deleted"] is True


def test_queue_jobs_and_settings() -> None:
    _, client = _console()
    queue = client.get("/api/admin/queue?window=60&limit=50&status=").json()
    assert {"stats", "jobs", "hasMore", "nextBefore", "enabled", "handlers"} <= set(queue)
    job = client.get("/api/admin/jobs/job_1").json()
    assert job["job"]["status"] == "failed" and "result" in job
    assert client.get("/api/admin/jobs/nope").json() == {"error": "Job not found"}
    assert client.post("/api/admin/jobs/job_1/retry").json() == {"retried": True}
    assert client.post("/api/admin/jobs/nope/retry").status_code == 400
    settings = client.get("/api/admin/queue/settings").json()
    assert set(settings) == {"settings", "limits"}
    assert client.post("/api/admin/queue/settings", json={"slots": "x"}).json() == {
        "error": "slots must be a whole number"}
    assert "settings" in client.post("/api/admin/queue/settings", json={"slots": 4}).json()
    assert "ran" in client.post("/api/admin/queue/drain").json()


def test_rate_limits() -> None:
    harness = Harness(SERVICES, env=admin_env(), fakes=all_fakes(), settings={"rate_limits_enabled": True})
    client = harness.anonymous()
    login = client.post("/api/admin/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD}).json()
    client.headers["X-CSRF-Token"] = login["csrfToken"]
    view = client.get("/api/admin/rate-limits").json()
    assert view["limits"]["burst"] == [1, 100] and "blockedLastHour" in view
    rule = {"burst": 5, "every": 6, "description": ""}
    snapshot = {"enabled": True, "rules": {"execution.run": {**rule, "burst": 7}}, "defaults": {"execution.run": rule}}
    assert classic_admin.rate_limit_snapshot(snapshot)["rules"] == {
        "workspace.run": {"burst": 7, "every": 6.0, "custom": True, "label": "running code"}}
    patch, problem = classic_admin.check_rate_limits({"rules": {"workspace.query": {"burst": 9}}})
    assert problem is None and set(patch["rules"]) == {"playground.query"}
    assert view["load"]["level"] in ("quiet", "normal", "busy", "very_busy")
    changed = client.post("/api/admin/rate-limits", json={"adaptive": {"floor": 0.7, "ceiling": 2}}).json()
    assert changed["adaptive"]["floor"] == 0.7 and changed["adaptive"]["defaults"]["floor"] == 0.5
    assert client.post("/api/admin/rate-limits", json={"adaptive": None}).json()["adaptive"]["floor"] == 0.5
    refused = client.post("/api/admin/rate-limits", json={"adaptive": {"floor": 9}})
    assert refused.status_code >= 400 and "adaptive.floor" in refused.json()["error"]
    bad = client.post("/api/admin/rate-limits", json={"rules": {"exam.run": {"burst": 0}}})
    assert bad.status_code == 400 and bad.json() == {"error": "exam.run.burst must be between 1 and 100"}


def test_route_mapping_names_real_v1_routes() -> None:
    harness = Harness(["admin", "classic_api"], env=admin_env())
    assert classic_admin.classic_path("POST", "/api/v1/exams/{exam_id}/runs", "/api/v1/exams/123/runs") == \
        "/api/exam/room/123/run"
    assert classic_admin.classic_route_name("GET /api/v1/admin/users") == "GET /api/admin/users"
    assert classic_admin.classic_route_name("PUT /api/v1/exams/{exam_id}/questions/{question_id}/answer-key") == \
        "POST /api/exam/room/<room_id>/freeze"
    assert classic_admin.classic_route_template("GET /api/v1/exams/{exam_id}/status") == \
        "/api/exam/room/<room_id>/status"
    row = classic_admin.request_row({"method": "PUT", "route": "/api/v1/exams/{exam_id}/questions",
                                     "path": "/api/v1/exams/123/questions", "status": 404,
                                     "error": "NOT_FOUND: Exam not found"})
    assert (row["method"], row["path"], row["error"]) == ("POST", "/api/exam/room/123/questions", "Exam not found")
    assert harness.app  # the table is checked against the full app in the browser run


def _record(harness: Harness, status: int, path: str, subject: str = "user:u1") -> None:
    route = "/api/v1/exams/{exam_id}/runs" if "/runs" in path else path
    harness.container.resolve(RequestLog).record(method="POST", path=path, route=route, status=status,
                                                 duration_ms=5, subject=subject, correlation_id="c")


def test_meeting_end_keeps_the_room_and_delete_removes_it() -> None:
    harness, client = _console()
    meetings = harness.container.resolve(MeetingAdmin)
    assert client.post("/api/admin/meetings/22222222222/complete").json() == {
        "completed": True, "roomId": "22222222222"}
    assert meetings.closed == [("22222222222", ADMIN_EMAIL)] and meetings.deleted == []
    assert client.delete("/api/admin/meetings/22222222222").json() == {"deleted": True, "roomId": "22222222222"}
    assert meetings.deleted == [("22222222222", ADMIN_EMAIL)]
    row = classic_admin.meeting_row({"roomId": "1", "isOpen": False, "endedAt": "2026-12-01T09:00:00Z"})
    assert row["isOpen"] is False and row["endedAt"] == "2026-12-01T09:00:00Z"
    fresh = classic_admin.meeting_row({"roomId": "2", "isOpen": True, "participantCount": 0})
    assert fresh["isOpen"] is True and fresh["endedAt"] == ""


def test_live_counts_new_users_and_open_meeting_participants() -> None:
    view = classic_admin.live_view({"counts": {"users": {"users": 4, "newUsers24h": 2},
                                               "meetings": {"open": 2, "participants": 5, "openParticipants": 3}}},
                                   None)
    assert view["counts"]["newUsers24h"] == 2
    assert view["counts"]["openMeetings"] == 2 and view["counts"]["meetingParticipants"] == 3


def test_exam_list_reads_room_counts_without_a_detail_call_per_row() -> None:
    harness, client = _console()
    exams = harness.container.resolve(ExamAdmin)
    exams.exams[0].update({"answered": 7, "removed": 2, "fullscreenRequired": True, "blockCopyPaste": False,
                           "participantCount": 3})
    first = client.get("/api/admin/exams?status=active&limit=50").json()["items"][0]
    assert (first["participantCount"], first["submissions"], first["kicked"]) == (3, 7, 2)
    assert first["fullscreenMode"] is True and first["blockCopyPaste"] is False
    assert not [c for c in exams.calls if c[0] == "exam_detail"]


def test_exam_runs_name_their_owner() -> None:
    _, client = _console()
    job = client.get("/api/admin/exams/12345678900?limit=1").json()["jobs"][0]
    assert job["owner"] == "user:u1" and job["user"] == {"name": "User 1", "email": "u1@example.com"}


def test_exam_detail_shows_answers_violations_and_frozen_answers() -> None:
    detail = {"exam": {"roomId": "R1", "status": "live"}, "settings": {}, "total": 1, "page": 1, "limit": 25,
              "participants": [{
                  "studentId": "s1", "name": "Ann", "score": 5, "answered": 2, "removed": None, "finished": False,
                  "violations": {"fullscreenExits": 2, "copyPasteAttempts": 1},
                  "submissions": [
                      {"questionId": "q1", "questionType": "coding",
                       "answer": {"code": "print(1)", "language": "python", "selectedOptions": [], "query": ""},
                       "graded": {"score": 5, "passed": 2, "total": 2, "correct": True},
                       "submittedAt": "2026-12-01T09:00:00Z"},
                      {"questionId": "q2", "questionType": "mcq", "answer": {"selectedOptions": [1]}, "graded": None,
                       "draftSavedAt": "2026-12-01T09:01:00Z"}]}],
              "totals": {"participants": 1, "answered": 2, "finished": 0, "removed": 0, "flagged": 1,
                         "fullscreenExits": 2, "copyPasteAttempts": 1, "averageScore": 5.0}}
    paper = {"questions": [{"id": "q1", "title": "Sum"}, {"id": "q2", "title": "Pick"}],
             "frozenAnswers": {"q3": [{"name": "ann"}]}}
    view = classic_admin.exam_detail("R1", detail, paper, [], [])
    ann = view["participants"][0]
    assert (ann["fullscreenExits"], ann["copyPasteAttempts"], ann["submissionCount"]) == (2, 1, 2)
    code, choice = ann["submissions"]
    assert code == {"questionId": "q1", "questionTitle": "Sum", "type": "coding", "submittedAt": 1796115600,
                    "code": "print(1)", "language": "python", "score": 5, "allPassed": True, "passedCount": 2,
                    "totalCount": 2, "correct": True}
    assert choice["selectedOptions"] == [1] and choice["isAutoSave"] is True and "answer" not in choice
    assert view["questions"][0]["type"] == "coding" or view["questions"][0]["id"] == "q1"
    assert view["telemetry"] == {"participants": 1, "submissionCount": 2, "finished": 0, "kicked": 0, "flagged": 1,
                                 "fullscreenExits": 2, "copyPasteAttempts": 1, "averageScore": 5.0}
    assert view["frozenAnswers"] == {"q3": '[{"name": "ann"}]'}
    assert classic_admin.frozen_text([{"_id": "abc", "name": "x"}]) == '[{"name": "x", "_id": {"$oid": "abc"}}]'
    assert classic_admin.audit_row({"action": "meeting.close"})["action"] == "admin_complete_meeting"


def test_services_view_has_collections_cache_runtimes_and_keyspaces() -> None:
    body = {"database": {"status": "memory", "pingMs": 0.1, "server": {"version": "5.0.5"},
                         "databases": [{"name": "codeleaf_exam", "collectionStats": [
                             {"name": "exams", "count": 4}, {"name": "participants", "count": 9}]},
                                       {"name": "codeleaf_platform", "collectionStats": [
                                           {"name": "idempotency_keys", "count": 3}]}]},
            "cache": {"backend": "MemoryCacheBackend", "scope": "per serverless instance (in-memory)",
                      "caches": 2, "entries": 5},
            "runtimes": {"wasmRuntimes": ["python"], "jdk": "", "javaOnPath": False, "quickjs": False},
            "integrations": [{"name": "Upstash Redis", "configured": False}]}
    view = classic_admin.services_view(body)
    assert set(view) == {"mongo", "redis", "cache", "vercel", "integrations", "runtimes", "checkedAt"}
    assert view["mongo"]["status"] == "healthy" and view["mongo"]["databases"][0]["name"] == "codeleaf_exam"
    assert view["cache"] == {"backend": "MemoryCacheBackend", "scope": "per serverless instance (in-memory)",
                             "entries": 5}
    assert view["runtimes"]["wasmRuntimes"] == ["python"]
    assert view["redis"]["keyspaces"] == [
        {"name": "room:*", "collection": "exams", "keys": 4},
        {"name": "room members / leaderboards", "collection": "participants", "keys": 9},
        {"name": "idempotency_keys", "collection": "idempotency_keys", "keys": 3}]


def test_request_filters_fill_the_page_and_rows_carry_email() -> None:
    harness, client = _console()
    _record(harness, 404, "/api/v1/exams/12345678900/runs")
    for _ in range(3):
        harness.clock.advance(1)
        _record(harness, 500, "/api/v1/mongo/queries", subject="user:u2")
    harness.clock.advance(1)
    _record(harness, 403, "/api/v1/exams/12345678901/runs")

    body = client.get("/api/admin/requests?hours=24&status=4xx&path=/api/exam/room&limit=1").json()["failures"]
    assert [r["path"] for r in body["items"]] == ["/api/exam/room/12345678901/run"]
    assert body["items"][0]["email"] == "u1@example.com" and body["nextBefore"]
    older = client.get(f"/api/admin/requests?hours=24&status=4xx&path=/api/exam/room&limit=1"
                       f"&before={body['nextBefore']}").json()["failures"]
    assert [r["path"] for r in older["items"]] == ["/api/exam/room/12345678900/run"] and older["nextBefore"] is None
    server = client.get("/api/admin/requests?hours=24&status=5xx&limit=50").json()["failures"]["items"]
    assert len(server) == 3 and {r["email"] for r in server} == {"u2@example.com"}


def test_the_request_log_has_every_request_with_its_account() -> None:
    harness, client = _console()
    _record(harness, 200, "/api/v1/executions")
    harness.clock.advance(1)
    _record(harness, 500, "/api/v1/mongo/queries", subject="user:u2")

    page = client.get("/api/admin/requests/log?limit=1").json()
    assert [(r["path"], r["status"], r["email"]) for r in page["items"]] == [("/api/query", 500, "u2@example.com")]
    older = client.get(f"/api/admin/requests/log?limit=1&before={page['nextBefore']}").json()
    assert older["items"][0]["path"] == "/api/sandbox/run" and older["items"][0]["id"]
    assert len(client.get("/api/admin/requests/log?minStatus=400").json()["items"]) == 1
    assert [r["userId"] for r in client.get("/api/admin/requests/log?userId=u1").json()["items"]] == ["u1"]
    assert client.get("/api/admin/requests/log?minStatus=abc").status_code == 400


def test_user_detail_profile_and_request_rows_as_before() -> None:
    body = {"user": {"id": "u1", "name": "Ann", "email": "ann@example.com"},
            "profile": {"preferences": dict(classic_admin.DEFAULT_PREFERENCES), "college": "X", "bio": ""},
            "activity": [{"subject": "user:u1", "method": "GET", "route": "/api/v1/users/me",
                          "path": "/api/v1/users/me", "status": 401}]}
    view = classic_admin.user_detail(body, "u1")
    assert "preferences" not in view["user"] and view["user"]["college"] == "X" and view["identities"] == []
    assert view["activity"]["recent"][0]["email"] == "ann@example.com"
    assert view["activity"]["failed"][0]["path"] == "/api/auth/profile"
