"""Operators stop waiting jobs, bring failed ones back and clear old results, always in bounded steps."""

from __future__ import annotations

from datetime import timedelta

import pytest

from codeleaf.common.errors import Conflict, NotFound, ValidationFailed
from codeleaf.contracts.jobs import JobContext, JobRejected, JobState
from codeleaf.services.jobs.tests.support import Jobs


def _failed(jobs: Jobs, count: int) -> list[str]:
    def reject(ctx: JobContext) -> None:
        raise JobRejected("NO", "No")

    jobs.registry.register("test.reject", reject)
    return [jobs.submit("test.reject", wait=5).id for _ in range(count)]


def test_a_waiting_job_is_cancelled_and_never_runs(jobs: Jobs) -> None:
    jobs.block_slots()
    view = jobs.submit()
    cancelled = jobs.admin.cancel(view.id, actor="ops")
    assert cancelled["state"] == "failed" and cancelled["error"]["code"] == "JOB_CANCELLED"
    assert jobs.doc(view.id)["cancelledBy"] == "ops"
    jobs.free_slots()
    assert jobs.queue.drain() == 0
    seen = jobs.queue.get(view.id, owner="user:u1")
    assert seen.state is JobState.FAILED and seen.error.status == 409
    assert jobs.admin.retry(view.id, actor="ops")["state"] == "queued"   # and it can come back


def test_only_waiting_jobs_are_cancelled(jobs: Jobs) -> None:
    done = jobs.submit(wait=5)
    with pytest.raises(Conflict) as refused:
        jobs.admin.cancel(done.id, actor="ops")
    assert refused.value.code == "JOB_NOT_CANCELLABLE"
    with pytest.raises(NotFound):
        jobs.admin.cancel("job_missing", actor="ops")
    jobs.block_slots()
    running = jobs.collection.find_one({"kind": "test.blocker"})["_id"]
    with pytest.raises(Conflict):
        jobs.admin.cancel(running, actor="ops")


def test_bulk_cancel_and_retry_are_bounded_and_filter_by_kind(jobs: Jobs) -> None:
    failed = _failed(jobs, 3)
    jobs.block_slots()
    waiting = []
    for _ in range(3):
        waiting.append(jobs.submit().id)
        jobs.clock.advance(1)
    assert jobs.admin.cancel_waiting(kind="test.reject", limit=10, actor="ops") == 0
    assert jobs.admin.cancel_waiting(limit=2, actor="ops") == 2   # the oldest two
    assert [jobs.doc(i)["state"] for i in waiting] == ["failed", "failed", "queued"]
    assert jobs.admin.retry_failed(kind="test.reject", limit=2, actor="ops") == 2
    assert sorted(jobs.doc(i)["state"] for i in failed) == ["failed", "queued", "queued"]


def test_purge_deletes_old_finished_jobs_only(jobs: Jobs) -> None:
    old = jobs.submit(wait=5).id
    old_failed = _failed(jobs, 1)[0]
    jobs.clock.advance(7200)
    fresh = jobs.submit(wait=5).id
    jobs.block_slots()
    waiting = jobs.submit().id
    purge = jobs.admin.purge_finished
    assert purge(older_than=timedelta(hours=1), states=("done",), limit=100, actor="ops") == 1
    assert jobs.doc(old) is None and jobs.doc(old_failed) and jobs.doc(fresh) and jobs.doc(waiting)
    assert purge(older_than=timedelta(0), states=("done", "failed", "superseded"), limit=1, actor="ops") == 1
    with pytest.raises(ValidationFailed):
        purge(older_than=timedelta(0), states=("queued",), limit=10, actor="ops")
