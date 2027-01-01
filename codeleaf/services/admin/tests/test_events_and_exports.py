"""The event stream pages exactly over several sources; exports are bounded and safe to open."""

from __future__ import annotations

import csv
import io
from datetime import timedelta

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.telemetry import RequestLog
from codeleaf.contracts.events import ExamEnded, ExamStarted, MeetingClosed, UserRegistered
from codeleaf.contracts.exam import ExamAdmin
from codeleaf.contracts.identity import IdentityAdmin
from codeleaf.services.admin.application.exports import Exporter
from codeleaf.services.admin.application.pulse import by_project
from codeleaf.services.admin.domain.csv_text import cell, to_csv
from codeleaf.services.admin.domain.stream import Position, page_of
from codeleaf.services.admin.infrastructure.cluster_probe import MongoClusterProbe
from codeleaf.services.admin.infrastructure.event_store import MongoPlatformEventLog
from codeleaf.services.admin.tests.fakes import T0, Console, console, control_fakes

V1 = "/api/v1/admin"


@pytest.fixture
def world(monkeypatch):
    # The events happen on a fixed day, and mongomock deletes expired rows by the real clock.
    monkeypatch.setattr(MongoPlatformEventLog, "RETENTION", timedelta(days=36500))
    fakes = control_fakes()
    fakes[IdentityAdmin].auth_events = [
        {"id": f"a{i}", "kind": "login", "userId": f"u{i % 3 + 1}", "success": i % 2 == 0, "ip": "10.0.0.1",
         "createdAt": T0 + timedelta(minutes=i // 2)} for i in range(8)]
    harness = console(fakes=fakes)
    bus = harness.events
    for minute in range(3):
        at = T0 + timedelta(minutes=minute)
        bus.publish(ExamStarted(room_id="12345678900", mentor_id="u1", started_at=at, occurred_at=at))
        bus.publish(ExamEnded(room_id="12345678900", mentor_id="u1", ended_at=at, reason="admin", occurred_at=at))
    bus.publish(MeetingClosed(room_id="22222222222", occurred_at=T0))
    bus.publish(UserRegistered(user_id="u2", email="u2@example.com", name="User 2", occurred_at=T0))
    return harness, Console(harness), fakes


def _rows(admin: Console, query: str = "") -> list[dict]:
    return admin.get(f"{V1}/events?limit=200{query}").json()["items"]


def test_every_source_is_merged_newest_first_with_names(world) -> None:
    _, admin, _ = world
    rows = _rows(admin)
    assert {r["source"] for r in rows} == {"admin", "auth", "platform"}
    assert [r["at"] for r in rows] == sorted((r["at"] for r in rows), reverse=True)
    started = next(r for r in rows if r["action"] == "exam.started")
    assert started["actor"] == {"kind": "user", "id": "u1", "name": "User 1", "email": "u1@example.com"}
    closed = next(r for r in rows if r["action"] == "meeting.closed")
    assert closed["actor"]["kind"] == "system" and closed["target"] == "22222222222" and "targetUser" not in closed
    registered = next(r for r in rows if r["action"] == "account.registered")
    assert registered["targetUser"] == {"name": "User 2", "email": "u2@example.com"}


@pytest.mark.parametrize("limit", [1, 2, 3, 5])
def test_pages_never_skip_or_repeat_even_with_equal_times(world, limit: int) -> None:
    _, admin, _ = world
    everything = [r["id"] for r in _rows(admin)]
    seen, cursor = [], ""
    for _ in range(40):
        page = admin.get(f"{V1}/events", params={"limit": limit, **({"cursor": cursor} if cursor else {})}).json()
        seen += [r["id"] for r in page["items"]]
        cursor = page["nextCursor"]
        if not cursor:
            break
    assert sorted(seen) == sorted(everything) and len(seen) == len(set(seen))


def test_filters(world) -> None:
    _, admin, _ = world
    assert {r["source"] for r in _rows(admin, "&source=auth")} == {"auth"}
    assert {r["action"] for r in _rows(admin, "&action=exam.")} == {"exam.started", "exam.ended"}
    assert {r["outcome"] for r in _rows(admin, "&source=auth&outcome=failed")} == {"failed"}
    assert {r["actor"]["id"] for r in _rows(admin, "&actor=u1@example.com")} == {"u1"}
    assert {r["actor"]["id"] for r in _rows(admin, "&actor=u2")} == {"u2"}
    assert {r["source"] for r in _rows(admin, "&actor=OPS@example.com")} == {"admin"}
    assert {r["target"] for r in _rows(admin, "&target=22222222222")} == {"22222222222"}
    assert {r["at"] for r in _rows(admin, "&source=platform&since=2026-12-01T09:01:00Z&until=2026-12-01T09:01:30Z")} \
        == {"2026-12-01T09:01:00Z"}
    for bad in ("source=moon", "outcome=maybe", "since=yesterday", "cursor=%25%25"):
        assert admin.get(f"{V1}/events?{bad}").status_code == 422, bad


def test_a_page_is_exact_without_a_store() -> None:
    rows = [{"id": str(i), "at": T0} for i in range(5)]
    first = page_of([rows], Position(), 2)
    second = page_of([rows], first.next, 2)
    third = page_of([rows], second.next, 2)
    assert [r["id"] for page in (first, second, third) for r in page.items] == ["4", "3", "2", "1", "0"]
    assert third.next is None


@pytest.mark.parametrize(("value", "written"), [
    ("=1+1", "'=1+1"), ("+91 98", "'+91 98"), ("-7", "'-7"), ("@SUM(A1)", "'@SUM(A1)"), ("\tx", "'\tx"),
    ("  =cmd", "'  =cmd"), (-2, "-2"), (True, "yes"), (None, ""), ("plain", "plain")])
def test_no_cell_starts_a_formula(value, written: str) -> None:
    assert cell(value) == written


def test_csv_quotes_and_marks_its_encoding() -> None:
    assert to_csv((("a", "A"), ("b", "B")), [{"a": 'x,"y"', "b": "é"}]) == '\ufeffA,B\r\n"x,""y""",é\r\n'


def _csv(response) -> list[list[str]]:
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))


def test_exports_carry_the_rows_their_size_and_an_audit_entry(world, monkeypatch) -> None:
    harness, admin, _ = world
    harness.container.resolve(RequestLog).record(method="GET", path="/x", route="/x", status=500, duration_ms=1,
                                                 subject="user:u1", correlation_id="c", error="=boom")
    users = admin.get(f"{V1}/exports/users.csv?q=example&sort=name")
    assert users.headers["content-type"].startswith("text/csv") and "attachment" in users.headers["content-disposition"]
    assert users.headers["x-row-count"] == "3" and users.headers["x-truncated"] == "false"
    assert [row[2] for row in _csv(users)[1:]] == ["u1@example.com", "u2@example.com", "u3@example.com"]
    assert len(_csv(admin.get(f"{V1}/exports/exams.csv"))) == 6
    results = _csv(admin.get(f"{V1}/exports/exams/12345678900/results.csv"))
    assert results[1][:3] == ["1", "'=HYPERLINK(1)", "'-7"] and "-2" in results[1]
    assert len(_csv(admin.get(f"{V1}/exports/events.csv?source=platform"))) == 9
    requests = _csv(admin.get(f"{V1}/exports/requests.csv?minStatus=500"))
    assert requests[1][7] == "'=boom"
    assert len(_csv(admin.get(f"{V1}/exports/requests.csv?minStatus=500&path=x"))) == 2
    assert len(_csv(admin.get(f"{V1}/exports/requests.csv?minStatus=500&path=y"))) == 1
    entry = admin.get(f"{V1}/events?action=export.users").json()["items"][0]
    assert entry["details"]["rows"] == 3 and entry["details"]["filters"] == {"q": "example", "sort": "name"}
    monkeypatch.setattr(Exporter, "MAX_EVENTS", 4)
    short = admin.get(f"{V1}/exports/events.csv")
    assert short.headers["x-row-count"] == "4" and short.headers["x-truncated"] == "true"


def test_the_pulse_reads_every_part_and_survives_a_failing_one(world, monkeypatch) -> None:
    _, admin, fakes = world
    body = admin.get(f"{V1}/pulse").json()
    assert body["projects"][0]["project"] == "app" and body["projects"][0]["status"] == "healthy"
    assert body["clusters"][0]["status"] == "memory" and body["clusters"][0]["name"] == "default"
    assert len(body["exams"]["live"]) == 5 and body["meetings"]["open"][0]["title"] == "Standup"
    assert body["traffic"]["windowSeconds"] == 300 and body["queue"]["windowSeconds"] == 300
    assert body["platform"] is None   # the platform_controls service is not enabled here


def test_live_rooms_and_jobs_name_the_account_behind_them(world) -> None:
    _, admin, fakes = world
    fakes[ExamAdmin].exams[0]["mentorId"] = "u1"
    fakes[ExamAdmin].exams[1]["mentorId"] = "nobody"
    body = admin.get(f"{V1}/pulse").json()
    mentors = {room["roomId"]: room["mentor"] for room in body["exams"]["live"]}
    assert mentors["12345678900"]["email"] == "u1@example.com" and mentors["12345678901"] is None
    assert "owner" in body["meetings"]["open"][0]
    job = admin.get(f"{V1}/jobs/job_1").json()
    assert job["user"]["email"] == "u1@example.com"


def test_instances_are_grouped_by_project_and_idle_projects_are_listed() -> None:
    now = T0
    rows = [{"instance": "core:h:1", "lastSeen": now, "requestsServed": 100, "serverErrorsServed": 10, "avgMs": 20.0,
             "rssBytes": 5, "recentRequests": 40, "recentServerErrors": 4},
            {"instance": "core:h:2", "lastSeen": now - timedelta(minutes=5), "requestsServed": 0},
            {"instance": "exam:h:1", "lastSeen": now, "requestsServed": 10, "avgMs": 10.0}]
    found = {p["project"]: p for p in by_project(rows, now)}
    assert {name: p["status"] for name, p in found.items()} == {"core": "degraded", "exam": "healthy",
                                                                "engine": "idle", "collab": "idle"}
    assert found["core"]["instances"] == 1 and found["core"]["serverErrorPercent"] == 10.0
    # Errors of some time ago, all answered well since: nothing is failing now.
    recovered = by_project([{**rows[0], "recentServerErrors": 0}], now)[0]
    assert (recovered["status"], recovered["serverErrors"], recovered["serverErrorPercent"]) == ("healthy", 10, 0.0)


class _Cluster:
    """A client that answers the few commands the probe sends."""

    def __init__(self, databases: dict[str, tuple[int, int]], *, down: bool = False) -> None:
        self.databases, self.down, self.admin = databases, down, self

    def command(self, name: str) -> dict:
        if self.down:
            raise ConnectionError("no")
        return {"ok": 1}

    def list_database_names(self) -> list[str]:
        return ["admin", "local", *self.databases]

    def __getitem__(self, name: str):
        data, index = self.databases[name]
        return type("Db", (), {"command": lambda self, _: {"dataSize": data, "indexSize": index, "objects": 3}})()


def test_clusters_report_their_use_of_the_free_limit() -> None:
    good, bad = _Cluster({"exam": (200, 56), "old": (256, 0)}), _Cluster({}, down=True)

    class Provider:
        is_memory = False

        def clusters(self):
            return [("default", good), ("identity", bad)]

        def owns(self, client, name):
            return name != "old"

    healthy, down = MongoClusterProbe(Provider(), FrozenClock(T0.timestamp()), limit_bytes=1024).clusters()
    assert healthy["usedBytes"] == 512 and healthy["usedPercent"] == 50.0 and healthy["status"] == "healthy"
    assert [d["inUse"] for d in healthy["databases"]] == [True, False]
    assert down["status"] == "down" and down["usedBytes"] is None
