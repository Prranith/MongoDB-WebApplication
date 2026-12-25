"""Restored console insights: request timeline, failure tables, instances, rich user rows,
request-log keyset paging, exam drawer tabs, meeting filters and the queue drain."""

from __future__ import annotations

from codeleaf.common.telemetry import RequestLog
from codeleaf.contracts.exam import ExamAdmin
from codeleaf.contracts.jobs import JobsAdmin
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.services.admin.tests.fakes import MEDIA_ID, PNG, Console, all_fakes, console


def _record(harness, status: int, *, subject: str = "user:u1", path: str = "/api/v1/runs", error: str = "",
            ms: float = 5) -> None:
    harness.container.resolve(RequestLog).record(method="POST", path=path, route=path, status=status,
                                                 duration_ms=ms, subject=subject, correlation_id="c", error=error)


def _audit(harness) -> list[dict]:
    return list(harness.mongo.database("codeleaf_admin")["audit_events"].find({}, {"_id": 0}))


# Request log -------------------------------------------------------------------------------
def test_request_log_pages_never_skip_or_repeat_rows_sharing_a_timestamp() -> None:
    harness = console()
    admin = Console(harness)
    for i in range(7):  # the frozen clock gives every row the same timestamp
        _record(harness, 200, path=f"/api/v1/runs/{i}")

    seen, cursor = [], None
    while True:
        page = admin.get("/api/v1/admin/requests?limit=3" + (f"&cursor={cursor}" if cursor else "")).json()
        seen += [row["path"] for row in page["items"]]
        cursor = page["nextCursor"]
        if not cursor:
            break

    assert sorted(seen) == sorted(f"/api/v1/runs/{i}" for i in range(7)) and len(seen) == 7
    assert admin.get("/api/v1/admin/requests?cursor=eyJiZWZvcmUiOiJ4In0").status_code == 422


def test_requests_record_the_error_message_and_skip_console_polling() -> None:
    harness = console()
    admin = Console(harness)
    harness.anonymous().get("/api/v1/nothing-here")
    admin.get("/api/v1/admin/overview")

    rows = admin.get("/api/v1/admin/requests").json()["items"]
    assert [r["path"] for r in rows] == ["/api/v1/nothing-here"]
    assert rows[0]["status"] == 404 and rows[0]["error"].startswith("NOT_FOUND")


def test_request_summary_has_a_server_timeline() -> None:
    harness = console()
    admin = Console(harness)
    _record(harness, 200, ms=10)
    _record(harness, 500, ms=30, error="INTERNAL: boom")
    harness.clock.advance(120)
    _record(harness, 429)

    body = admin.get("/api/v1/admin/requests/summary?window=900").json()
    assert body["requests"] == 3 and body["failures"] == 2 and body["serverErrors"] == 1
    assert body["bucketSeconds"] == 30 and 30 <= len(body["timeline"]) <= 32
    assert sum(p["requests"] for p in body["timeline"]) == 3
    assert sum(p["failures"] for p in body["timeline"]) == 2
    busy = [p for p in body["timeline"] if p["requests"]]
    assert busy[0]["t"].endswith("Z") and busy[0]["requests"] == 2 and busy[0]["avgMs"] == 20.0
    assert body["routes"][0]["route"] == "POST /api/v1/runs" and body["slowest"]
    overview = admin.get("/api/v1/admin/overview?window=900").json()
    assert len(overview["requests"]["timeline"]) == len(body["timeline"])
    assert admin.get("/api/v1/admin/requests/summary?window=10").status_code == 422


def test_failure_tables_group_by_user_and_route_with_names() -> None:
    harness = console(fakes=all_fakes())
    admin = Console(harness)
    _record(harness, 500, subject="user:u2", error="INTERNAL: boom")
    _record(harness, 404, subject="user:u2", path="/api/v1/exams/1", error="NOT_FOUND: Exam not found")
    _record(harness, 429, subject="ip:1.2.3.4")
    _record(harness, 200, subject="user:u1")

    body = admin.get("/api/v1/admin/requests/failures?hours=24").json()
    assert body["hours"] == 24 and body["total"] == 3
    top = body["byCaller"][0]
    assert top["subject"] == "user:u2" and top["count"] == 2 and top["serverErrors"] == 1
    assert top["userId"] == "u2" and top["user"] == {"name": "User 2", "email": "u2@example.com"}
    assert body["byCaller"][1]["user"] is None
    routes = {(r["route"], r["status"]): r for r in body["byRoute"]}
    assert routes[("POST /api/v1/exams/1", 404)]["lastError"] == "NOT_FOUND: Exam not found"
    assert admin.get("/api/v1/admin/requests/failures?hours=5").status_code == 422


# Instances ---------------------------------------------------------------------------------
def test_instances_report_process_numbers() -> None:
    harness = console()
    body = Console(harness).get("/api/v1/admin/instances").json()

    current = body["current"]
    assert current["pid"] and current["uptimeSeconds"] >= 0 and current["cpuCount"]
    assert "rssBytes" in current and "cpuPercent" in current and current["threads"] >= 1
    assert body["instances"][0]["current"] is True and body["instances"][0]["lastSeen"].endswith("Z")


# Users -------------------------------------------------------------------------------------
def test_user_rows_carry_presence_providers_and_seven_day_traffic() -> None:
    harness = console(fakes=all_fakes())
    _record(harness, 200, subject="user:u1")
    _record(harness, 500, subject="user:u1")
    body = Console(harness).get("/api/v1/admin/users").json()

    rows = {u["id"]: u for u in body["items"]}
    u1, u2, u3 = rows["u1"], rows["u2"], rows["u3"]
    assert u1["avatar"].startswith("data:image/") and u1["hasAvatar"] is True and u1["providers"] == ["password"]
    assert (u1["requests7d"], u1["failures7d"], u1["online"]) == (2, 1, True) and u1["lastRequestAt"]
    assert u1["activeSessions"] == 2 and u1["emailVerified"] is True
    assert u2["online"] is False and u2["lastSeenAt"] == "2026-12-01T09:00:00Z" and u2["requests7d"] == 0
    assert u3["emailVerified"] is False


def test_user_detail_lists_the_users_jobs_and_totals() -> None:
    fakes = all_fakes()
    harness = console(fakes=fakes)
    _record(harness, 404, subject="user:u1")
    body = Console(harness).get("/api/v1/admin/users/u1").json()

    assert [j["id"] for j in body["jobs"]] == ["job_1"]
    assert fakes[JobsAdmin].recent_calls[-1]["owner"] == "user:u1"
    assert body["totals"] == {"requests7d": 1, "failures7d": 1}


# Exams -------------------------------------------------------------------------------------
def test_exam_list_accepts_live_and_waiting_together() -> None:
    fakes = all_fakes()
    fakes[ExamAdmin].exams[1]["status"] = "waiting"
    fakes[ExamAdmin].exams[3]["status"] = "ended"
    original = fakes[ExamAdmin].list_exams

    def by_status(*, status: str = "", before=None, limit: int = 50):
        return [e for e in original(status=status, before=before, limit=100) if not status or e["status"] == status][:limit]

    fakes[ExamAdmin].list_exams = by_status
    admin = Console(console(fakes=fakes))

    first = admin.get("/api/v1/admin/exams?status=live,waiting&limit=2").json()
    assert [e["title"] for e in first["items"]] == ["Exam 0", "Exam 1"]
    rest = admin.get(f"/api/v1/admin/exams?status=live,waiting&limit=2&cursor={first['nextCursor']}").json()
    assert [e["title"] for e in rest["items"]] == ["Exam 2", "Exam 4"] and rest["nextCursor"] is None
    assert admin.get("/api/v1/admin/exams?status=live,paused").status_code == 422


def test_exam_drawer_tabs_paper_media_and_jobs() -> None:
    fakes = all_fakes()
    admin = Console(console(fakes=fakes))
    room = "12345678900"

    paper = admin.get(f"/api/v1/admin/exams/{room}/paper").json()
    assert paper["questions"][0]["media"] == [{"id": MEDIA_ID, "url": f"/api/v1/admin/media/{MEDIA_ID}"}]
    assert "hostToken" not in paper["questions"][0] and paper["datasets"][0]["sample"] == [{"_id": 1}]
    assert paper["paperAudit"][0]["at"] == "2026-12-01T09:00:00Z"

    media = admin.get(f"/api/v1/admin/exams/{room}/media").json()
    assert media["items"][0]["questions"] == [{"id": "q1", "title": "Pick one"}]
    assert media["items"][0]["url"] == f"/api/v1/admin/media/{MEDIA_ID}" and media["missing"] == ["f" * 32]

    file = admin.get(f"/api/v1/admin/media/{MEDIA_ID}")
    assert file.status_code == 200 and file.content == PNG and file.headers["content-type"] == "image/png"
    assert file.headers["x-content-type-options"] == "nosniff"
    assert admin.get("/api/v1/admin/media/" + "0" * 32).status_code == 404
    assert console(fakes=all_fakes()).anonymous().get(f"/api/v1/admin/media/{MEDIA_ID}").status_code == 401

    jobs = admin.get(f"/api/v1/admin/exams/{room}/jobs").json()
    assert [j["id"] for j in jobs["items"]] == ["job_1"]
    assert fakes[JobsAdmin].recent_calls[-1]["room_id"] == room
    assert admin.get("/api/v1/admin/exams/99999999999/paper").status_code == 404


def test_exam_media_tab_degrades_without_the_media_service() -> None:
    from codeleaf.contracts.media import MediaLibrary

    fakes = all_fakes()
    del fakes[MediaLibrary]
    admin = Console(console(fakes=fakes))

    response = admin.get("/api/v1/admin/exams/12345678900/media")
    assert response.status_code == 503 and response.json()["error"]["details"] == {"service": "media"}
    assert admin.get("/api/v1/admin/exams/12345678900/paper").status_code == 200


# Meetings ----------------------------------------------------------------------------------
def test_meetings_filter_open_and_closed_and_show_the_event_log() -> None:
    fakes = all_fakes()
    admin = Console(console(fakes=fakes))

    assert [m["roomId"] for m in admin.get("/api/v1/admin/meetings?status=open").json()["items"]] == ["22222222222"]
    assert [m["roomId"] for m in admin.get("/api/v1/admin/meetings?status=closed").json()["items"]] == ["44444444444"]
    assert len(admin.get("/api/v1/admin/meetings").json()["items"]) == 2
    assert fakes[MeetingAdmin].calls[-1] == ("list_meetings", "")
    assert admin.get("/api/v1/admin/meetings?status=paused").status_code == 422
    detail = admin.get("/api/v1/admin/meetings/22222222222").json()
    assert detail["events"][0]["payload"] == {"text": "hi"} and "hostToken" not in detail


# Queue -------------------------------------------------------------------------------------
def test_run_waiting_jobs_now_is_an_audited_operator_action() -> None:
    fakes = all_fakes()
    harness = console(fakes=fakes)
    admin = Console(harness)

    response = admin.write("POST", "/api/v1/admin/queue/drain")
    assert response.status_code == 200 and response.json() == {"ran": 2, "queuedBefore": 2, "queuedAfter": 0}
    assert fakes[JobsAdmin].drains == [(10.0, "ops@example.com")]
    entry = next(e for e in _audit(harness) if e["action"] == "queue.drain")
    assert entry["metadata"] == {"ran": 2} and entry["outcome"] == "success"

    viewer = Console(console(role="auditor", fakes=all_fakes()))
    assert viewer.write("POST", "/api/v1/admin/queue/drain").status_code == 403
