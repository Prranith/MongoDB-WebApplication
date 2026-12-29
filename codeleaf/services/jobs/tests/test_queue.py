"""Queue behaviour: inline runs, queueing, ordering, dedupe, supersede, leases,
retries, permanent failures, serial keys, degraded and disabled modes."""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import timedelta

import pytest

from codeleaf.common import progress
from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import Forbidden, NotFound
from codeleaf.contracts.jobs import JobContext, JobRejected, JobSpec, JobState, JobView, Priority
from codeleaf.services.jobs.application.queue_service import _WaitReport
from codeleaf.services.jobs.domain.model import Job
from codeleaf.services.jobs.tests.support import Jobs


def test_free_slot_runs_the_job_inline_and_returns_the_result(jobs: Jobs) -> None:
    view = jobs.submit(payload={"a": 1}, wait=25)

    assert view.state is JobState.DONE
    assert view.result == {"echo": {"a": 1}, "attempt": 1}
    stored = jobs.doc(view.id)
    assert stored["state"] == "done" and stored["attempts"] == 1
    assert view.id.startswith("job_") and stored["worker"]
    assert stored["expireAt"] > stored["finishedAt"]


def test_full_slots_queue_the_job_and_a_later_drain_runs_it(jobs: Jobs) -> None:
    jobs.block_slots()
    view = jobs.submit()

    assert view.state is JobState.QUEUED and view.position == 0 and view.result is None
    assert jobs.queue.drain() == 0  # still full: nothing runs

    jobs.free_slots()
    assert jobs.queue.drain() == 1
    done = jobs.queue.get(view.id, owner="user:u1")
    assert done.state is JobState.DONE and done.result["echo"] == {"n": 1}


def test_positions_follow_priority_then_age_and_claims_follow_positions(jobs: Jobs) -> None:
    order: list[str] = []
    jobs.registry.register("test.record", lambda ctx: order.append(ctx.payload["name"]))
    jobs.block_slots()
    names = [("bg1", Priority.BACKGROUND), ("ui1", Priority.INTERACTIVE), ("ui2", Priority.INTERACTIVE),
             ("bg2", Priority.BACKGROUND)]
    views = {name: jobs.submit("test.record", payload={"name": name}, priority=prio) for name, prio in names}

    positions = {name: jobs.queue.get(v.id, owner="user:u1").position for name, v in views.items()}
    assert positions == {"ui1": 0, "ui2": 1, "bg1": 2, "bg2": 3}

    jobs.free_slots()
    assert jobs.queue.drain() == 4
    assert order == ["ui1", "ui2", "bg1", "bg2"]


def test_resubmitting_a_dedupe_key_returns_the_same_job(jobs: Jobs) -> None:
    calls: list[int] = []
    jobs.registry.register("test.count", lambda ctx: calls.append(1) or {"ok": True})
    jobs.block_slots()
    first = jobs.submit("test.count", dedupe_key="click-1")
    again = jobs.submit("test.count", dedupe_key="click-1")
    other_owner = jobs.submit("test.count", owner="user:u2", dedupe_key="click-1")

    assert first.id == again.id != other_owner.id
    assert jobs.collection.count_documents({"kind": "test.count"}) == 2

    jobs.free_slots()
    jobs.queue.drain()
    after = jobs.submit("test.count", dedupe_key="click-1", wait=5)
    assert after.id == first.id and after.state is JobState.DONE and after.result == {"ok": True}
    assert len(calls) == 2  # one per owner, never re-run by the resubmission


def test_a_newer_job_supersedes_older_queued_ones_in_its_scope(jobs: Jobs) -> None:
    jobs.block_slots()
    old = jobs.submit(supersede_scope="exam:r1:s1", payload={"v": "old"})
    unrelated = jobs.submit(supersede_scope="exam:r1:s2")
    new = jobs.submit(supersede_scope="exam:r1:s1", payload={"v": "new"})

    old_doc = jobs.doc(old.id)
    assert old_doc["state"] == "superseded" and old_doc["supersededBy"] == new.id
    assert jobs.doc(unrelated.id)["state"] == "queued"
    assert jobs.doc(new.id)["state"] == "queued"
    assert jobs.queue.get(old.id, owner="user:u1").state is JobState.SUPERSEDED


def test_running_jobs_are_not_superseded(jobs: Jobs) -> None:
    jobs.block_slots()
    old = jobs.submit(supersede_scope="scope")
    jobs.collection.update_one({"_id": old.id}, {"$set": {"state": "running", "leaseUntil":
                                                          jobs.clock.now() + timedelta(seconds=60)}})
    jobs.submit(supersede_scope="scope")

    assert jobs.doc(old.id)["state"] == "running"


def test_a_job_whose_worker_died_is_claimed_again_after_its_lease(jobs: Jobs) -> None:
    jobs.block_slots()
    view = jobs.submit()
    jobs.collection.update_one({"_id": view.id}, {"$set": {
        "state": "running", "worker": "dead", "attempts": 1, "leaseUntil": jobs.clock.now() + timedelta(seconds=90)}})
    jobs.free_slots()

    assert jobs.queue.drain() == 0  # lease still live
    jobs.clock.advance(91)
    assert jobs.queue.drain() == 1
    stored = jobs.doc(view.id)
    assert stored["state"] == "done" and stored["attempts"] == 2


def test_a_job_whose_final_attempt_died_is_failed_not_run_again(jobs: Jobs) -> None:
    calls: list[int] = []
    jobs.registry.register("test.count", lambda ctx: calls.append(1))
    jobs.block_slots()
    view = jobs.submit("test.count")
    jobs.collection.update_one({"_id": view.id}, {"$set": {
        "state": "running", "worker": "dead", "attempts": 3, "leaseUntil": jobs.clock.now() - timedelta(seconds=1)}})
    jobs.free_slots()

    jobs.queue.drain()
    stored = jobs.doc(view.id)
    assert stored["state"] == "failed" and stored["error"]["code"] == "JOB_FAILED" and not calls


def test_crashing_jobs_are_retried_with_backoff_then_failed(jobs: Jobs) -> None:
    attempts: list[int] = []

    @jobs.handler("test.crash")
    def crash(ctx: JobContext) -> None:
        attempts.append(ctx.attempt)
        raise RuntimeError("sandbox crashed")

    view = jobs.submit("test.crash")
    assert view.state is JobState.QUEUED
    first = jobs.doc(view.id)
    assert first["attempts"] == 1 and "sandbox crashed" in first["lastError"]
    assert first["availableAt"] - jobs.clock.now() >= timedelta(seconds=4.99)

    jobs.clock.advance(4)
    assert jobs.queue.drain() == 0 and attempts == [1]  # still backing off
    jobs.clock.advance(1)
    jobs.queue.drain()
    assert attempts == [1, 2] and jobs.doc(view.id)["state"] == "queued"
    jobs.clock.advance(10)  # 5 s × attempt 2
    assert jobs.queue.drain() == 1

    failed = jobs.queue.get(view.id, owner="user:u1")
    assert attempts == [1, 2, 3]
    assert failed.state is JobState.FAILED
    assert (failed.error.code, failed.error.status) == ("JOB_FAILED", 500)
    assert "sandbox" not in failed.error.message  # operator detail stays private
    assert "sandbox crashed" in jobs.doc(view.id)["lastError"]


def test_rejections_and_app_errors_fail_at_once_with_their_status(jobs: Jobs) -> None:
    @jobs.handler("test.rejected")
    def rejected(ctx: JobContext) -> None:
        raise JobRejected("EXAM_ENDED", "The exam has ended", status=409)

    @jobs.handler("test.forbidden")
    def forbidden(ctx: JobContext) -> None:
        raise Forbidden("You were removed", code="PARTICIPANT_REMOVED")

    first = jobs.submit("test.rejected", wait=5)
    second = jobs.submit("test.forbidden", wait=5)

    assert first.state is JobState.FAILED and (first.error.code, first.error.status) == ("EXAM_ENDED", 409)
    assert second.state is JobState.FAILED
    assert (second.error.code, second.error.message, second.error.status) == (
        "PARTICIPANT_REMOVED", "You were removed", 403)
    assert jobs.doc(first.id)["attempts"] == 1 and jobs.doc(second.id)["attempts"] == 1


def test_a_held_serial_key_keeps_the_job_waiting_without_using_an_attempt(jobs: Jobs) -> None:
    calls: list[int] = []
    jobs.registry.register("test.count", lambda ctx: calls.append(1) or {"ok": True})
    jobs.locks.insert_one({"_id": "room1|s1", "owner": "other", "leaseUntil": jobs.clock.now() + timedelta(seconds=60)})

    view = jobs.submit("test.count", serial_key="room1|s1")

    assert view.state is JobState.QUEUED and not calls
    assert jobs.doc(view.id)["attempts"] == 0
    jobs.locks.delete_many({})
    jobs.clock.advance(1)
    assert jobs.queue.drain() == 1 and calls == [1]
    assert jobs.locks.count_documents({}) == 0  # released after the run


def test_jobs_sharing_a_serial_key_never_run_concurrently(jobs: Jobs) -> None:
    active: dict[str, int] = {"now": 0, "max": 0}
    lock = threading.Lock()

    @jobs.handler("test.slow")
    def slow(ctx: JobContext) -> dict:
        with lock:
            active["now"] += 1
            active["max"] = max(active["max"], active["now"])
        time.sleep(0.03)
        with lock:
            active["now"] -= 1
        return {"i": ctx.payload["i"]}

    with ThreadPoolExecutor(max_workers=4) as pool:
        views = list(pool.map(lambda i: jobs.submit("test.slow", payload={"i": i}, serial_key="student-1", wait=0.2),
                              range(4)))
    for _ in range(10):
        jobs.clock.advance(2)
        jobs.queue.drain()

    assert active["max"] == 1
    assert all(jobs.doc(v.id)["state"] == "done" for v in views)


def test_a_burst_runs_every_job_exactly_once_with_few_slots(jobs: Jobs) -> None:
    calls: list[int] = []
    lock = threading.Lock()

    @jobs.handler("test.burst")
    def burst(ctx: JobContext) -> dict:
        time.sleep(0.005)
        with lock:
            calls.append(ctx.payload["i"])
        return {"i": ctx.payload["i"]}

    jobs.admin.update_settings({"slots": 3}, actor="test")
    with ThreadPoolExecutor(max_workers=12) as pool:
        views = list(pool.map(lambda i: jobs.submit("test.burst", owner=f"user:s{i}", payload={"i": i}),
                              range(40)))
    for _ in range(50):  # follow-up polls/drains, no worker process
        pending = [v for v in views if jobs.doc(v.id)["state"] != "done"]
        if not pending:
            break
        jobs.queue.drain()

    assert not pending
    assert sorted(calls) == list(range(40))


def test_waiting_submitters_help_drain_other_jobs(jobs: Jobs) -> None:
    jobs.block_slots()
    queued = jobs.submit(owner="user:u2")
    jobs.free_slots()
    jobs.locks.insert_one({"_id": "busy", "owner": "other", "leaseUntil": jobs.clock.now() + timedelta(hours=1)})

    mine = jobs.submit(serial_key="busy", wait=0.2)

    assert mine.state is JobState.QUEUED
    assert jobs.doc(queued.id)["state"] == "done"  # run by the waiting submitter


def test_progress_reaches_the_submitter_only_for_its_own_job(jobs: Jobs) -> None:
    @jobs.handler("test.progress")
    def report(ctx: JobContext) -> dict:
        progress.report(0.5, f"half of {ctx.payload['who']}")
        return {}

    events: list[str] = []
    token = progress.activate(progress.ProgressReporter(sink=lambda event: events.append(event.label)))
    try:
        jobs.submit("test.progress", payload={"who": "mine"}, wait=5)
        jobs.block_slots()
        jobs.submit("test.progress", owner="user:u2", payload={"who": "theirs"})
        jobs.free_slots()
        assert jobs.queue.drain() == 1
    finally:
        progress.deactivate(token)

    assert events == ["half of mine"]


def test_an_unknown_kind_fails_without_running(jobs: Jobs) -> None:
    view = jobs.submit("ghost.kind", wait=5)

    assert view.state is JobState.FAILED and view.error.code == "UNKNOWN_JOB_KIND"
    assert jobs.doc(view.id)["state"] == "failed"


def test_a_stored_job_of_an_unregistered_kind_fails_when_claimed(jobs: Jobs) -> None:
    jobs.block_slots()
    view = jobs.submit()
    jobs.collection.update_one({"_id": view.id}, {"$set": {"kind": "removed.service"}})
    jobs.free_slots()

    jobs.queue.drain()
    assert jobs.doc(view.id)["error"]["code"] == "UNKNOWN_JOB_KIND"


def test_an_oversized_result_fails_the_job(jobs: Jobs) -> None:
    jobs.registry.register("test.huge", lambda ctx: {"blob": "x" * (4 * 1024 * 1024 + 1)})

    view = jobs.submit("test.huge", wait=5)

    assert view.state is JobState.FAILED
    assert (view.error.code, view.error.status) == ("RESULT_TOO_LARGE", 422)
    assert "result" not in jobs.doc(view.id)


def test_results_are_normalised_to_json(jobs: Jobs) -> None:
    moment = jobs.clock.now()
    jobs.registry.register("test.dates", lambda ctx: {"at": moment, "tuple": (1, 2)})

    inline = jobs.submit("test.dates", wait=5)
    polled = jobs.queue.get(inline.id, owner="user:u1")

    assert inline.result == polled.result == {"at": str(moment), "tuple": [1, 2]}


def test_turning_the_queue_off_runs_jobs_inline_without_storing_them(jobs: Jobs) -> None:
    jobs.block_slots()
    jobs.admin.update_settings({"enabled": False}, actor="test")

    view = jobs.submit(wait=0)

    assert view.state is JobState.DONE and view.result["echo"] == {"n": 1}
    assert jobs.collection.count_documents({"kind": "test.echo"}) == 0


def test_get_hides_jobs_of_other_owners(jobs: Jobs) -> None:
    view = jobs.submit(wait=5)

    assert jobs.queue.get(view.id, owner="user:u1").state is JobState.DONE
    for owner in ("user:u2", "", "ip:1.2.3.4"):
        with pytest.raises(NotFound):
            jobs.queue.get(view.id, owner=owner)
    with pytest.raises(NotFound):
        jobs.queue.get("job_missing", owner="user:u1")


def test_specs_are_plain_contract_objects(jobs: Jobs) -> None:
    spec = JobSpec(kind="test.echo", payload={"k": "v"}, owner="user:u1", meta={"roomId": "r1"})
    view = jobs.queue.submit(spec)

    assert jobs.doc(view.id)["meta"] == {"roomId": "r1"}
    assert "meta" not in view.result["echo"]


def test_a_waiting_caller_hears_its_place_in_the_queue_once_per_change(jobs: Jobs) -> None:
    jobs.block_slots()
    jobs.submit(payload={"first": True})
    events: list[progress.ProgressEvent] = []
    token = progress.activate(progress.ProgressReporter(sink=events.append))
    try:
        view = jobs.submit(wait=4)
    finally:
        progress.deactivate(token)

    assert view.state is JobState.QUEUED and view.position == 1
    assert [e.stage for e in events] == ["queue"]
    assert events[0].label == "Queued: 1 job ahead of yours"
    assert events[0].wait_seconds and events[0].detail == f"about {events[0].wait_seconds} s"
    assert events[0].to_dict()["waitSeconds"] == events[0].wait_seconds


def test_the_place_in_the_queue_is_not_looked_up_on_every_pass() -> None:
    clock = FrozenClock()
    looked_up: list[str] = []

    def view(job: Job) -> JobView:
        looked_up.append(job.id)
        return JobView(job.id, job.kind, job.state, position=3, estimated_wait_seconds=30 - len(looked_up))

    job = Job.new(JobSpec(kind="test.echo", payload={}, owner="user:u1"), job_id="j1", now=clock.now())
    events: list[progress.ProgressEvent] = []
    token = progress.activate(progress.ProgressReporter(sink=events.append))
    try:
        waiting = _WaitReport(view, clock)
        for _ in range(11):   # five seconds of half-second passes
            waiting.report(job)
            clock.advance(0.5)
        waiting.report(replace(job, state=JobState.RUNNING))   # told at once
    finally:
        progress.deactivate(token)

    assert len(looked_up) == 3
    assert [e.wait_seconds for e in events] == [29, 28, 27, None] and events[-1].label == "Running on the server"
