from __future__ import annotations

from datetime import UTC, datetime, timedelta

import mongomock

from codeleaf.common.clock import FrozenClock
from codeleaf.common.http.middleware import error_summary
from codeleaf.common.instances import InstanceMonitor, ProcessProbe
from codeleaf.common.request_stats import bucket_for, failure_groups, summarize, timeline
from codeleaf.common.telemetry import FanOutRecorder, RequestLog

T0 = datetime(2026, 12, 1, 9, 0, 5, tzinfo=UTC)


def _row(seconds: float, status: int = 200, ms: float = 10, subject: str = "user:a", error: str = "") -> dict:
    return {"at": T0 + timedelta(seconds=seconds), "status": status, "ms": ms, "method": "GET",
            "route": "/api/v1/x", "subject": subject, "error": error}


def test_bucket_sizes_keep_timelines_short() -> None:
    assert [bucket_for(w) for w in (900, 3600, 21600, 86400, 604800)] == [30, 60, 600, 1800, 10800]


def test_timeline_buckets_are_aligned_and_include_empty_ones() -> None:
    rows = [_row(0), _row(10, 500, ms=30), _row(70, 404)]
    points = timeline(rows, since=T0, until=T0 + timedelta(seconds=119), bucket_seconds=60)

    assert [p["t"] for p in points] == ["2026-12-01T09:00:00Z", "2026-12-01T09:01:00Z", "2026-12-01T09:02:00Z"]
    assert [(p["requests"], p["failures"], p["serverErrors"]) for p in points] == [(2, 1, 1), (1, 1, 0), (0, 0, 0)]
    assert points[0]["avgMs"] == 20.0 and points[2]["avgMs"] is None


def test_summary_totals_and_failure_groups() -> None:
    rows = [_row(0), _row(1, 500, error="INTERNAL: x"), _row(2, 429, subject="ip:1.1.1.1")]
    s = summarize(rows, window_seconds=900, since=T0, until=T0 + timedelta(seconds=3))
    assert (s["requests"], s["failures"], s["serverErrors"], s["rateLimited"]) == (3, 2, 1, 1)
    assert s["statusClasses"] == {"2xx": 1, "5xx": 1, "4xx": 1} and s["activeCallers"] == 2
    assert s["statuses"] == {"200": 1, "500": 1, "429": 1}

    groups = failure_groups(rows)
    assert [g["subject"] for g in groups["byCaller"]] == ["ip:1.1.1.1", "user:a"]
    assert groups["byCaller"][1]["lastError"] == "INTERNAL: x"
    assert {(g["route"], g["status"]) for g in groups["byRoute"]} == {("GET /api/v1/x", 500), ("GET /api/v1/x", 429)}


def test_refusals_by_a_switch_are_failures_but_not_server_errors() -> None:
    paused = "FEATURE_DISABLED: Sign-in is paused"
    log = RequestLog(mongomock.MongoClient(tz_aware=True).db.requests, FrozenClock())
    for error in (paused, "INTERNAL: x"):
        log.record(method="POST", path="/api/v1/auth/sessions", route="/r", status=503, duration_ms=1, subject="s",
                   correlation_id="c", error=error)
    summary = log.summary(900)
    assert (summary["failures"], summary["serverErrors"]) == (2, 1)
    assert sum(point["serverErrors"] for point in summary["timeline"]) == 1
    assert log.failures()["byCaller"][0]["serverErrors"] == 1
    log.record(method="GET", path="/x", route="/r", status=504, duration_ms=1, subject="s", correlation_id="c")
    assert [row.get("error") for row in log.recent(min_status=500)] == [None, "INTERNAL: x"]
    assert len(log.recent(min_status=400)) == 3   # they stay in the list of failures

    clock = FrozenClock()
    monitor = InstanceMonitor(mongomock.MongoClient(tz_aware=True).db.instances, clock, instance_id="host:1")
    monitor.record(status=503, duration_ms=1, error=paused)
    monitor.record(status=503, duration_ms=1, error="INTERNAL: x")
    now = monitor.snapshot()
    assert (now["serverErrorsServed"], now["recentRequests"], now["recentServerErrors"]) == (1, 2, 1)
    clock.advance(301)
    later = monitor.snapshot()
    assert (later["serverErrorsServed"], later["recentRequests"], later["recentServerErrors"]) == (1, 0, 0)


def test_request_log_keyset_paging_with_equal_timestamps() -> None:
    log = RequestLog(mongomock.MongoClient(tz_aware=True).db.requests, FrozenClock())
    for i in range(5):
        log.record(method="GET", path=f"/api/v1/{i}", route="/r", status=200, duration_ms=1, subject="s",
                   correlation_id="c")
    first = log.recent(limit=2)
    last = first[-1]
    rest = log.recent(limit=10, before=last["at"], before_id=last["id"])
    assert len({r["id"] for r in first + rest}) == 5 and len(first + rest) == 5
    assert log.subject_stats(["s", "other"], since=last["at"] - timedelta(seconds=1)) == {
        "s": {"requests": 5, "failures": 0, "last": last["at"]}}


def test_polls_that_worked_are_kept_an_hour_and_everything_else_a_week() -> None:
    clock = FrozenClock()
    requests = mongomock.MongoClient(tz_aware=True).db.requests
    log = RequestLog(requests, clock, routine={"GET /poll"})
    for method, route, status in (("GET", "/poll", 200), ("GET", "/poll", 500), ("POST", "/poll", 200)):
        log.record(method=method, path=route, route=route, status=status, duration_ms=1, subject="s",
                   correlation_id="c")
    kept = [(row["expireAt"] - row["at"]).total_seconds() for row in requests.find().sort("_id", 1)]
    assert kept == [3600, 7 * 86400, 7 * 86400]


def test_long_windows_count_the_same_before_and_after_the_polls_expire() -> None:
    clock = FrozenClock()
    requests = mongomock.MongoClient(tz_aware=True).db.requests
    log = RequestLog(requests, clock, routine={"GET /poll", "POST /beat"})
    start = clock.now()
    for method, route, status in [("GET", "/poll", 200)] * 6 + [("POST", "/beat", 204), ("GET", "/poll", 500),
                                                               ("POST", "/poll", 200), ("POST", "/run", 429)]:
        log.record(method=method, path=route, route=route, status=status, duration_ms=10, subject="s",
                   correlation_id="c")

    def seen() -> tuple:
        day, user = log.summary(86400), log.subject_stats(["s"], since=clock.now() - timedelta(days=7))["s"]
        assert day["routineIncluded"] is False
        return day["requests"], day["errorRate"], user["requests"], user["failures"]

    hour = log.summary(3600)
    assert (hour["requests"], hour["routineIncluded"]) == (10, True)
    assert log.subject_stats(["s"], since=start - timedelta(seconds=1))["s"]["requests"] == 10
    before = seen()
    requests.delete_many({"expireAt": {"$lte": clock.now() + RequestLog.ROUTINE_RETENTION}})   # as the TTL index will
    assert requests.count_documents({}) == 3
    assert before == seen() == (3, 66.67, 3, 2)


def test_telemetry_does_not_wait_for_a_cluster_that_is_out_of_reach() -> None:
    from pymongo.errors import ServerSelectionTimeoutError

    from codeleaf.common.persistence.mongo import Outage

    clock = FrozenClock()
    outage, tries = Outage(clock), []
    down = mongomock.MongoClient(tz_aware=True).db.anything

    def unreachable(*_args, **_options) -> None:
        tries.append(1)
        raise ServerSelectionTimeoutError("no servers")

    down.create_index = unreachable  # type: ignore[method-assign]
    recorder = FanOutRecorder(RequestLog(down, clock, outage=outage),
                              InstanceMonitor(down, clock, instance_id="host:1", outage=outage))
    row = {"method": "GET", "path": "/p", "route": "/p", "status": 200, "duration_ms": 1, "subject": "s",
           "correlation_id": "c"}
    for _ in range(3):
        recorder.record(**row)
    assert len(tries) == 1
    clock.advance(Outage.RETRY_SECONDS)
    recorder.record(**row)
    assert len(tries) == 2


def test_routine_calls_name_real_routes() -> None:
    from codeleaf.app import create_app
    from codeleaf.app.factory import ROUTINE_CALLS
    from codeleaf.app.testing import all_routes

    routes = {f"{method} {route.path}" for route in all_routes(create_app()) for method in getattr(route, "methods", None) or ()}
    assert routes >= ROUTINE_CALLS


def test_error_summary_reads_the_error_envelope() -> None:
    assert error_summary(b'{"error": {"code": "NOT_FOUND", "message": "Exam not found"}}') == \
        "NOT_FOUND: Exam not found"
    assert error_summary(b'{"error": "Sign-in is paused", "code": "FEATURE_DISABLED"}') == \
        "FEATURE_DISABLED: Sign-in is paused"   # the classic envelope
    assert error_summary(b'{"error": "Not here"}') == "Not here" and error_summary(b'{"code": "X"}') == ""
    assert error_summary(b"not json") == "" and error_summary(b"") == ""


def test_fan_out_recorder_isolates_failures() -> None:
    seen = []

    class Broken:
        def record(self, **_):
            raise RuntimeError("boom")

    class Good:
        def record(self, **fields):
            seen.append(fields["status"])

    FanOutRecorder(Broken(), Good()).record(status=201)
    assert seen == [201]


def test_process_probe_and_instance_heartbeats_work_on_this_platform() -> None:
    clock = FrozenClock()
    snapshot = ProcessProbe(clock).snapshot()
    assert snapshot["pid"] and snapshot["cpuCount"] and snapshot["threads"] >= 1
    assert snapshot["uptimeSeconds"] == 0 and snapshot["cpuSeconds"] >= 0

    monitor = InstanceMonitor(mongomock.MongoClient(tz_aware=True).db.instances, clock, instance_id="host:1")
    monitor.record(status=500, duration_ms=12)
    monitor.record(status=200, duration_ms=8)
    current = monitor.snapshot()
    assert (current["requestsServed"], current["failuresServed"], current["avgMs"]) == (2, 1, 10.0)
    listed = monitor.instances()
    assert [i["instance"] for i in listed] == ["host:1"] and listed[0]["current"] is True
