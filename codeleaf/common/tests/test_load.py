"""Adaptive limits: the policy (pure), the monitor (caching, smoothing, failures) and the limiter using them."""

from __future__ import annotations

from datetime import timedelta

import mongomock
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import RateLimited, ValidationFailed
from codeleaf.common.live_settings import LiveSettings
from codeleaf.common.load import (
    UNKNOWN_LOAD,
    AdaptiveSettings,
    LoadLevel,
    LoadMonitor,
    LoadSignals,
    ThresholdPolicy,
)
from codeleaf.common.ratelimit import MemoryBucketStore, RateLimiter, RateRule
from codeleaf.common.traffic import RequestTraffic

SETTINGS = AdaptiveSettings()
POLICY = ThresholdPolicy()
RUN = RateRule(5, 6.0, "Runs")
LOGIN = RateRule(8, 7.5, "Sign-ins")


class FakeSource:
    """A load source whose answer the test sets; counts its reads."""

    def __init__(self, signals: LoadSignals | None = None) -> None:
        self.signals = signals
        self.error: Exception | None = None
        self.reads = 0

    def read_load(self) -> LoadSignals | None:
        self.reads += 1
        if self.error:
            raise self.error
        return self.signals


def queue(running: int, wait: float = 0.0, slots: int = 8) -> LoadSignals:
    return LoadSignals(queued=0, running=running, slots=slots, expected_wait_seconds=wait)


IDLE, FULL = queue(0), queue(8, wait=30.0)


# Policy -----------------------------------------------------------------------
def test_pressure_combines_slots_in_use_and_the_wait_for_one() -> None:
    assert POLICY.pressures(queue(4), SETTINGS) == {"queue": 0.5}
    assert POLICY.pressures(queue(8, wait=5.0), SETTINGS) == {"queue": 1.5}
    assert POLICY.pressures(LoadSignals(requests_per_minute=7500), SETTINGS) == {"requests": 0.5}
    assert POLICY.pressures(LoadSignals(), SETTINGS) == {}


def test_multiplier_runs_from_ceiling_to_floor_without_jumps_and_never_rises_with_load() -> None:
    values = [POLICY.multiplier(step / 100, SETTINGS) for step in range(0, 400)]

    assert values[0] == SETTINGS.ceiling and values[-1] == SETTINGS.floor
    assert all(a >= b for a, b in zip(values, values[1:], strict=False))
    assert max(a - b for a, b in zip(values, values[1:], strict=False)) < 0.03
    assert POLICY.multiplier(0.6, SETTINGS) == POLICY.multiplier(0.8, SETTINGS) == 1.0  # normal: as declared


def test_an_exam_of_300_students_leaves_the_declared_limits() -> None:
    polls, heartbeats, autosaves, runs = 20.2, 2, 4, 1   # requests a minute of one student's page
    traffic = LoadSignals(requests_per_minute=round(300 * (polls + heartbeats + autosaves + runs)))
    pressure = POLICY.pressures(traffic, SETTINGS)["requests"]

    assert POLICY.multiplier(pressure, SETTINGS) >= 1.0
    assert POLICY.level(pressure, SETTINGS, None) is LoadLevel.NORMAL


def test_level_needs_a_margin_to_change_back_or_forth() -> None:
    assert [POLICY.level(p, SETTINGS, None) for p in (0.1, 0.5, 1.0, 2.0)] == [
        LoadLevel.QUIET, LoadLevel.NORMAL, LoadLevel.BUSY, LoadLevel.VERY_BUSY]
    assert POLICY.level(0.82, SETTINGS, LoadLevel.NORMAL) is LoadLevel.NORMAL
    assert POLICY.level(0.90, SETTINGS, LoadLevel.NORMAL) is LoadLevel.BUSY
    assert POLICY.level(0.78, SETTINGS, LoadLevel.BUSY) is LoadLevel.BUSY
    assert POLICY.level(0.70, SETTINGS, LoadLevel.BUSY) is LoadLevel.NORMAL
    assert POLICY.level(3.0, SETTINGS, LoadLevel.QUIET) is LoadLevel.VERY_BUSY


# Settings ---------------------------------------------------------------------
@pytest.mark.parametrize("changes", [
    {"floor": 0.1}, {"ceiling": 9}, {"floor": "x"}, {"floor": True}, {"floor": float("nan")}, {"enabled": 1},
    {"nope": 1}, {"quietBelow": 0.9}, {"veryBusyAbove": 0.5}])
def test_invalid_settings_are_refused_and_ignored_when_stored(changes: dict) -> None:
    with pytest.raises(ValidationFailed):
        SETTINGS.changed(changes)
    if "nope" not in changes:
        assert SETTINGS.overlaid(changes) == SETTINGS


# Monitor ----------------------------------------------------------------------
def test_reads_one_source_per_refresh_and_none_in_between() -> None:
    clock, first, second = FrozenClock(), FakeSource(IDLE), FakeSource(LoadSignals(requests_per_minute=30_000))
    monitor = LoadMonitor(clock, sources=[first, second])

    for _ in range(20):
        assert monitor.reading(SETTINGS).level is LoadLevel.QUIET
    assert (first.reads, second.reads) == (1, 0)

    clock.advance(LoadMonitor.REFRESH_SECONDS)
    reading = monitor.reading(SETTINGS)
    assert (first.reads, second.reads) == (1, 1)
    assert reading.cause == "requests" and reading.signals.running == 0

    clock.advance(LoadMonitor.REFRESH_SECONDS)
    monitor.reading(SETTINGS)
    assert (first.reads, second.reads) == (2, 1)


def test_a_sudden_change_arrives_gradually() -> None:
    clock, source = FrozenClock(), FakeSource(IDLE)
    monitor = LoadMonitor(clock, sources=[source])
    seen = [monitor.reading(SETTINGS).multiplier]
    source.signals = FULL
    for _ in range(12):
        clock.advance(LoadMonitor.REFRESH_SECONDS)
        seen.append(monitor.reading(SETTINGS).multiplier)

    assert seen[0] == SETTINGS.ceiling and seen[-1] == SETTINGS.floor
    assert all(a >= b for a, b in zip(seen, seen[1:], strict=False)) and len(set(seen)) > 3


def test_small_wobbles_leave_the_multiplier_alone() -> None:
    clock, source = FrozenClock(), FakeSource(queue(8, wait=2.0))
    monitor = LoadMonitor(clock, sources=[source])
    first = monitor.reading(SETTINGS).multiplier
    for wait in (2.3, 1.8, 2.2, 1.9):
        source.signals = queue(8, wait=wait)
        clock.advance(LoadMonitor.REFRESH_SECONDS)
        assert monitor.reading(SETTINGS).multiplier == first


def test_an_unavailable_or_failing_signal_means_as_declared_and_is_not_retried_at_once() -> None:
    clock, source = FrozenClock(), FakeSource(FULL)
    monitor = LoadMonitor(clock, sources=[source])
    assert monitor.reading(SETTINGS).multiplier == SETTINGS.floor

    source.error = RuntimeError("database down")
    clock.advance(LoadMonitor.REFRESH_SECONDS)
    assert monitor.reading(SETTINGS) == UNKNOWN_LOAD and UNKNOWN_LOAD.multiplier == 1.0
    for _ in range(5):
        clock.advance(LoadMonitor.REFRESH_SECONDS)
        assert monitor.reading(SETTINGS) == UNKNOWN_LOAD
    assert source.reads == 2

    source.error = None
    clock.advance(LoadMonitor.RETRY_SECONDS)
    assert monitor.reading(SETTINGS).level is LoadLevel.VERY_BUSY


def test_switched_off_or_without_sources_nothing_is_read() -> None:
    source = FakeSource(FULL)
    assert LoadMonitor(FrozenClock(), sources=[source]).reading(AdaptiveSettings(enabled=False)) == UNKNOWN_LOAD
    assert source.reads == 0
    assert LoadMonitor(FrozenClock()).reading(SETTINGS) == UNKNOWN_LOAD


def test_changed_settings_apply_without_waiting_for_the_next_read() -> None:
    monitor = LoadMonitor(FrozenClock(), sources=[FakeSource(FULL)])
    assert monitor.reading(SETTINGS).multiplier == 0.5
    assert monitor.reading(SETTINGS.changed({"floor": 0.8})).multiplier == 0.8


# Rules and the limiter --------------------------------------------------------
def test_a_scaled_rule_is_bounded() -> None:
    assert RUN.scaled(1.0, max_every=45) is RUN
    assert RUN.scaled(1.5, max_every=45) == RateRule(8, 4.0, "Runs")
    assert RUN.scaled(0.5, max_every=45) == RateRule(3, 12.0, "Runs")
    assert RateRule(3, 40.0).scaled(0.25, max_every=45) == RateRule(1, 45.0)
    assert RateRule(3, 60.0).scaled(0.5, max_every=45).every == 60.0   # slower by its own declaration
    assert RateRule(90, 1.0).scaled(3.0, max_every=45).burst == 100


def _limiter(source: FakeSource, clock: FrozenClock) -> RateLimiter:
    settings = LiveSettings(mongomock.MongoClient(tz_aware=True).db.live_settings, "rate_limits", clock=clock)
    limiter = RateLimiter(MemoryBucketStore(), settings, clock=clock, load=LoadMonitor(clock, sources=[source]),
                          adaptive_rules={"execution.run"})
    limiter.define("execution.run", RUN)
    limiter.define("auth.login", LOGIN)
    return limiter


def _allowed(limiter: RateLimiter, rule: str, subject: str) -> tuple[int, RateLimited]:
    for taken in range(200):
        try:
            limiter.check(rule, subject)
        except RateLimited as limited:
            return taken, limited
    raise AssertionError("never limited")


@pytest.mark.parametrize(("signals", "burst", "wait", "level", "tightened"), [
    (IDLE, 8, 4.0, "quiet", False), (queue(5), 5, 6.0, "normal", False), (FULL, 3, 12.0, "very_busy", True),
    (None, 5, 6.0, "normal", False)])
def test_adaptive_rules_follow_the_load_and_say_so(signals, burst, wait, level, tightened) -> None:
    taken, limited = _allowed(_limiter(FakeSource(signals), FrozenClock()), "execution.run", "u")

    assert taken == burst and limited.retry_after == pytest.approx(wait)
    assert limited.details == {"rule": "execution.run", "limit": {"burst": burst, "every": wait},
                               "retryAfter": wait, "level": level, "tightened": tightened}


@pytest.mark.parametrize("signals", [IDLE, FULL])
def test_other_rules_stay_as_declared_and_never_read_the_load(signals: LoadSignals) -> None:
    source = FakeSource(signals)
    taken, limited = _allowed(_limiter(source, FrozenClock()), "auth.login", "u")

    assert taken == LOGIN.burst and limited.retry_after == pytest.approx(LOGIN.every)
    assert source.reads == 0


def test_waiting_as_long_as_told_is_enough() -> None:
    clock = FrozenClock()
    limiter = _limiter(FakeSource(FULL), clock)
    _, limited = _allowed(limiter, "execution.run", "u")

    clock.advance(limited.retry_after)
    limiter.check("execution.run", "u")


@pytest.mark.parametrize(("told_by", "answered_by"), [(IDLE, FULL), (FULL, IDLE)])
def test_the_wait_told_holds_on_an_instance_that_sees_another_load(told_by, answered_by) -> None:
    clock, store = FrozenClock(), MemoryBucketStore()

    def instance(signals: LoadSignals) -> RateLimiter:
        limiter = RateLimiter(store, clock=clock, load=LoadMonitor(clock, sources=[FakeSource(signals)]),
                              adaptive_rules={"execution.run"})
        limiter.define("execution.run", RUN)
        return limiter

    first, second = instance(told_by), instance(answered_by)
    _, told = _allowed(first, "execution.run", "u")
    with pytest.raises(RateLimited) as elsewhere:
        second.check("execution.run", "u")
    assert elsewhere.value.retry_after == pytest.approx(told.retry_after)
    assert elsewhere.value.details["limit"]["every"] == told.details["limit"]["every"]
    assert elsewhere.value.details["tightened"] is told.details["tightened"] is (told_by is FULL)

    clock.advance(told.retry_after)
    second.check("execution.run", "u")


def test_an_operators_new_pace_counts_at_once_for_a_caller_who_waits() -> None:
    clock = FrozenClock()
    limiter = _limiter(FakeSource(FULL), clock)
    _allowed(limiter, "execution.run", "u")
    limiter.update(rules={"execution.run": {"burst": 5, "every": 1}})

    clock.advance(2)   # half the pace, as before, of the new declaration
    limiter.check("execution.run", "u")


def test_adaptive_settings_are_stored_reset_and_shown() -> None:
    limiter = _limiter(FakeSource(FULL), FrozenClock())
    limiter.update(adaptive={"floor": 0.8, "maxWaitSeconds": 60}, actor="ops@example.com")

    snapshot = limiter.snapshot()
    assert snapshot["adaptive"]["floor"] == 0.8 and snapshot["adaptive"]["defaults"]["floor"] == 0.5
    assert snapshot["adaptive"]["rules"] == ["execution.run"] and snapshot["enabled"] is True
    assert snapshot["load"]["level"] == "very_busy" and snapshot["load"]["multiplier"] == 0.8
    assert snapshot["load"]["signals"]["running"] == 8
    assert snapshot["effective"] == {"execution.run": {"burst": 4, "every": 7.5, "adaptive": True},
                                     "auth.login": {"burst": 8, "every": 7.5, "adaptive": False}}

    for bad in ({"floor": 0.01}, {"nope": None}, {"busyAbove": 0.2}):
        with pytest.raises(ValidationFailed):
            limiter.update(adaptive=bad)
    limiter.update(rules={"auth.login": {"burst": 4, "every": 9}})
    assert limiter.snapshot()["adaptive"]["floor"] == 0.8  # untouched by a change of the rules
    limiter.update(adaptive={"floor": None})
    assert limiter.snapshot()["adaptive"]["floor"] == 0.5
    assert limiter.snapshot()["adaptive"]["maxWaitSeconds"] == 60
    limiter.update(adaptive={"enabled": False})
    assert limiter.snapshot()["effective"]["execution.run"]["burst"] == RUN.burst


# Traffic ----------------------------------------------------------------------
def test_traffic_counts_the_last_minute_and_extrapolates_a_full_sample(monkeypatch) -> None:
    clock = FrozenClock()
    log = mongomock.MongoClient(tz_aware=True).db.request_log
    traffic = RequestTraffic(log, clock)
    assert traffic.read_load() == LoadSignals(requests_per_minute=0, active_callers=0)

    log.insert_many([{"at": clock.now() - timedelta(seconds=s), "subject": f"user:{s % 3}"} for s in range(120)])
    assert traffic.read_load() == LoadSignals(requests_per_minute=61, active_callers=3)

    monkeypatch.setattr(RequestTraffic, "SAMPLE", 31)   # the newest 31 rows span 30 seconds
    assert traffic.read_load().requests_per_minute == 62
