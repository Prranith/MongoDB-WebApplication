"""The waiting time of queued jobs, and the queue as a load signal for the rate limits."""

from __future__ import annotations

from datetime import timedelta

import pytest

from codeleaf.app.testing import Harness
from codeleaf.common.load import AdaptiveSettings
from codeleaf.common.ratelimit import RateLimiter
from codeleaf.services.jobs.application.pulse import QueuePulse
from codeleaf.services.jobs.domain.estimate import (
    MAX_ESTIMATE_SECONDS,
    backlog_seconds,
    wait_seconds,
    whole_seconds,
)
from codeleaf.services.jobs.tests.support import Jobs


@pytest.mark.parametrize(("ahead", "running", "slots", "run_ms", "expected"), [
    (0, 0, 8, 1000, 0.0),       # a free slot: now
    (3, 4, 8, 1000, 0.0),       # four free slots, three jobs ahead
    (4, 4, 8, 1000, 0.125),     # the first one that has to wait for a slot
    (0, 8, 8, 4000, 0.5),
    (15, 8, 8, 4000, 8.0),
    (2, 1, 1, 3000, 9.0),
    (0, 1, 1, None, 2.0),       # nothing finished recently: the assumed run time
    (0, 9, 8, 800, 0.1),        # more running than slots (an operator lowered them)
    (100_000, 1, 1, 60_000, MAX_ESTIMATE_SECONDS),
])
def test_backlog_from_jobs_ahead_slots_and_run_time(ahead, running, slots, run_ms, expected) -> None:
    assert backlog_seconds(ahead=ahead, running=running, slots=slots,
                           average_run_ms=run_ms) == pytest.approx(expected)


@pytest.mark.parametrize(("waiting", "running", "slots", "expected"), [
    (1, 0, 8, 0.0),       # a free slot: now
    (1, 1, 1, 2.0),       # alone in the queue: the next turn
    (3, 1, 1, 4.0),       # one of the turns 1, 2 and 3
    (4, 7, 8, 0.375),     # one of four gets the free slot, the others turns 1 to 3
    (0, 8, 8, 0.25),      # a reading that has not seen this job yet
])
def test_wait_is_the_average_turn_among_the_waiting_jobs(waiting, running, slots, expected) -> None:
    assert wait_seconds(waiting=waiting, running=running, slots=slots, average_run_ms=2000) == pytest.approx(expected)


def test_estimates_are_whole_seconds_and_at_least_one() -> None:
    assert [whole_seconds(w) for w in (0.0, 0.4, 1.0, 1.2)] == [1, 1, 1, 2]


def _finished(jobs: Jobs, run_ms: int, *, ago: float = 5) -> None:
    now = jobs.clock.now()
    jobs.collection.insert_one({"_id": f"done{run_ms}{ago}", "key": f"done{run_ms}{ago}", "kind": "test.echo",
                                "state": "done", "runMs": run_ms, "waitMs": 100,
                                "finishedAt": now - timedelta(seconds=ago), "expireAt": now + timedelta(days=1)})


def test_a_queued_job_carries_an_estimate_that_follows_the_queue(jobs: Jobs) -> None:
    client = jobs.h.login_as("u1")
    _finished(jobs, 4000)
    _finished(jobs, 6000)
    _finished(jobs, 60_000, ago=600)   # too old to count
    jobs.block_slots()
    first, second = jobs.submit(), jobs.submit()

    assert first.estimated_wait_seconds == 5 and second.estimated_wait_seconds == 8   # one or two turns of 5 s
    body = client.get(f"/api/v1/jobs/{second.id}").json()["job"]
    assert body == {"id": second.id, "state": "queued", "position": 1, "estimatedWaitSeconds": 8}

    jobs.collection.delete_one({"_id": first.id})
    assert client.get(f"/api/v1/jobs/{second.id}").json()["job"]["estimatedWaitSeconds"] == 5


def test_a_failing_estimate_never_fails_the_poll(jobs: Jobs, monkeypatch) -> None:
    def broken(self):
        raise RuntimeError("no aggregate")

    monkeypatch.setattr(QueuePulse, "activity", broken)
    jobs.block_slots()
    view = jobs.submit()
    assert view.position == 0 and view.estimated_wait_seconds is None


def test_the_queue_informs_the_rate_limits_with_one_query_per_refresh(monkeypatch) -> None:
    harness = Harness(services=["jobs"], settings={"rate_limits_enabled": True})
    jobs = Jobs(harness)
    jobs.registry.register("test.echo", lambda ctx: {})
    limiter = harness.container.resolve(RateLimiter)
    calls = []
    original = type(jobs.collection).aggregate
    monkeypatch.setattr(type(jobs.collection), "aggregate",
                        lambda self, *a, **k: calls.append(self.name) or original(self, *a, **k))

    assert limiter.snapshot()["load"]["level"] == "quiet"
    limiter.snapshot()
    assert calls == ["jobs"]

    jobs.block_slots()                      # the only slot is taken, and 20 jobs wait for it
    for _ in range(20):
        jobs.submit()
    harness.clock.advance(60)               # past the smoothing: the queue is read first again
    load = limiter.snapshot()["load"]
    assert load["signals"]["queued"] == 20 and load["signals"]["expectedWaitSeconds"] == 42.0
    assert load["level"] == "very_busy" and load["cause"] == "queue"
    assert load["multiplier"] == AdaptiveSettings().floor


def test_dead_workers_do_not_count_and_a_disabled_queue_gives_no_signal(jobs: Jobs) -> None:
    limiter = jobs.h.container.resolve(RateLimiter)
    jobs.block_slots()
    jobs.collection.update_many({}, {"$set": {"leaseUntil": jobs.clock.now() - timedelta(seconds=1)}})
    assert limiter.snapshot()["load"]["signals"]["running"] == 0

    jobs.admin.update_settings({"enabled": False}, actor="test")
    jobs.h.clock.advance(120)
    limiter.snapshot()
    assert limiter.snapshot()["load"]["signals"]["running"] is None


def test_jobs_whose_caller_left_are_not_load(jobs: Jobs) -> None:
    from codeleaf.services.jobs.infrastructure.mongo_repository import open_job_stores

    jobs.block_slots()
    jobs.submit()
    now, reader = jobs.clock.now(), open_job_stores(jobs.collection).activity
    recent = reader.activity(now=now, since=now - QueuePulse.RECENT)
    later = now + timedelta(minutes=5)
    assert (recent.queued, reader.activity(now=later, since=later - QueuePulse.RECENT).queued) == (1, 0)
