"""Operator use cases: numbers, lists, details, retries and live settings."""

from __future__ import annotations

from datetime import datetime

import pytest

from codeleaf.common.errors import Conflict, NotFound, ValidationFailed
from codeleaf.app.testing import Harness
from codeleaf.contracts.jobs import JobContext, JobRejected, JobState, Priority
from codeleaf.services.jobs.tests.support import Jobs


def _reject(ctx: JobContext) -> None:
    raise JobRejected("BAD_INPUT", "Bad input")


def test_stats_summarise_states_kinds_and_timings(jobs: Jobs) -> None:
    jobs.registry.register("test.reject", _reject)
    jobs.submit(wait=5)
    jobs.submit("test.reject", wait=5)
    jobs.block_slots()
    jobs.submit(priority=Priority.BACKGROUND)

    stats = jobs.admin.stats(3600)

    assert stats["byState"] == {"queued": 1, "running": 1, "done": 1, "failed": 1, "superseded": 0}
    assert stats["byKind"] == {"test.echo": {"queued": 1}, "test.blocker": {"running": 1}}
    assert (stats["running"], stats["queued"], stats["slots"]) == (1, 1, 1)
    assert stats["failures"] == 1 and stats["finishedInWindow"] == 2
    assert stats["avgWaitMs"] == 0 and stats["avgRunMs"] == 0
    assert stats["kinds"] == ["test.echo", "test.reject"]
    assert "exam_submit" not in str(stats)  # no invented default kind


def test_recent_lists_newest_first_filters_and_pages(jobs: Jobs) -> None:
    jobs.block_slots()
    ids = []
    for _ in range(3):
        ids.append(jobs.submit().id)
        jobs.clock.advance(1)

    rows = jobs.admin.recent(state="queued")
    assert [r["id"] for r in rows] == ids[::-1]
    assert "payload" not in rows[0] and "result" not in rows[0]
    assert rows[0]["createdAt"].endswith("Z")

    newest = datetime.fromisoformat(rows[0]["createdAt"].replace("Z", "+00:00"))
    older = jobs.admin.recent(state="queued", before=newest)
    assert [r["id"] for r in older] == ids[1::-1]
    assert len(jobs.admin.recent(limit=1)) == 1
    with pytest.raises(ValidationFailed):
        jobs.admin.recent(state="exploded")


def test_detail_shows_everything_including_payload_and_result(jobs: Jobs) -> None:
    view = jobs.submit(payload={"code": "print(1)"}, meta={"roomId": "r1"}, wait=5)

    detail = jobs.admin.detail(view.id)
    assert detail["payload"] == {"code": "print(1)"} and detail["meta"] == {"roomId": "r1"}
    assert detail["result"] == {"echo": {"code": "print(1)"}, "attempt": 1}
    assert detail["state"] == "done" and detail["finishedAt"].endswith("Z")
    assert jobs.admin.detail("job_missing") is None


def test_retry_requeues_failed_jobs_with_attempts_reset(jobs: Jobs) -> None:
    outcomes = iter([JobRejected("FLAKY", "Upstream said no"), {"ok": True}])

    @jobs.handler("test.flaky")
    def flaky(ctx: JobContext):
        value = next(outcomes)
        if isinstance(value, Exception):
            raise value
        return value

    view = jobs.submit("test.flaky", wait=5)
    assert view.state is JobState.FAILED

    retried = jobs.admin.retry(view.id, actor="ops@example.com")
    assert retried["state"] == "queued" and retried["attempts"] == 0 and retried["error"] is None
    assert jobs.doc(view.id)["retriedBy"] == "ops@example.com"

    assert jobs.queue.drain() == 1
    assert jobs.queue.get(view.id, owner="user:u1").result == {"ok": True}

    with pytest.raises(Conflict) as refused:
        jobs.admin.retry(view.id, actor="ops")
    assert refused.value.code == "JOB_NOT_RETRYABLE"
    with pytest.raises(NotFound):
        jobs.admin.retry("job_missing", actor="ops")


def test_superseded_jobs_can_be_retried(jobs: Jobs) -> None:
    jobs.block_slots()
    old = jobs.submit(supersede_scope="s")
    jobs.submit(supersede_scope="s")

    assert jobs.admin.retry(old.id, actor="ops")["supersededBy"] is None
    assert jobs.doc(old.id)["state"] == "queued"


def test_settings_change_live_and_null_resets_to_the_default(jobs: Jobs) -> None:
    initial = jobs.admin.settings()
    assert (initial["slots"], initial["leaseSeconds"], initial["maxAttempts"], initial["enabled"]) == (8, 90, 3, True)
    assert initial["source"]["slots"] == "default" and initial["limits"]["slots"] == {"min": 1, "max": 200}

    changed = jobs.admin.update_settings({"slots": 2, "maxAttempts": 5, "enabled": False}, actor="ops@example.com")
    assert (changed["slots"], changed["maxAttempts"], changed["enabled"]) == (2, 5, False)
    assert changed["source"]["slots"] == "admin" and changed["updatedBy"] == "ops@example.com"
    assert changed["updatedAt"].endswith("Z")

    reset = jobs.admin.update_settings({"slots": None, "enabled": None}, actor="ops")
    assert (reset["slots"], reset["enabled"], reset["maxAttempts"]) == (8, True, 5)
    assert reset["source"]["slots"] == "default"


@pytest.mark.parametrize("changes", [{"slots": 500}, {"slots": 0}, {"slots": True}, {"slots": "8"},
                                     {"leaseSeconds": 10}, {"maxAttempts": 1.5}, {"enabled": "yes"},
                                     {"workers": 3}])
def test_invalid_settings_are_rejected(jobs: Jobs, changes: dict) -> None:
    with pytest.raises(ValidationFailed) as error:
        jobs.admin.update_settings(changes, actor="ops")
    assert error.value.details["fields"][0]["field"] == next(iter(changes))
    assert jobs.admin.settings()["source"]["slots"] == "default"


def test_other_instances_pick_up_settings_after_the_refresh_interval(jobs: Jobs) -> None:
    jobs.admin.settings()  # cached
    jobs.h.mongo.database("codeleaf_jobs")["settings"].update_one(
        {"_id": "queue"}, {"$set": {"slots": 3}}, upsert=True)  # written by another instance

    assert jobs.admin.settings()["slots"] == 8
    jobs.clock.advance(10)
    assert jobs.admin.settings()["slots"] == 3


def test_environment_sets_the_defaults_with_legacy_aliases() -> None:
    env = {"EXAM_GRADING_SLOTS": "4", "EXECUTION_QUEUE_LEASE_SECONDS": "120", "EXECUTION_QUEUE_MAX_ATTEMPTS": "99",
           "EXAM_GRADING_QUEUE": "off", "EXECUTION_QUEUE_START_WINDOW_SECONDS": "5"}
    jobs = Jobs(Harness(services=["jobs"], env=env))

    settings = jobs.admin.settings()
    assert (settings["slots"], settings["leaseSeconds"], settings["maxAttempts"], settings["enabled"]) == (
        4, 120, 10, False)
    assert settings["startWindowSeconds"] == 5
    preferred = Jobs(Harness(services=["jobs"], env={"EXECUTION_QUEUE_SLOTS": "6", "EXAM_GRADING_SLOTS": "4"}))
    assert preferred.admin.settings()["slots"] == 6


def test_env_disabled_queue_runs_inline() -> None:
    jobs = Jobs(Harness(services=["jobs"], env={"EXECUTION_QUEUE": "0"}))
    jobs.registry.register("test.echo", lambda ctx: {"ok": True})

    view = jobs.submit()
    assert view.state is JobState.DONE and jobs.collection.count_documents({}) == 0


def test_recent_filters_by_room_and_owner(jobs: Jobs) -> None:
    jobs.block_slots()
    in_room = jobs.submit(meta={"roomId": "12345678901"}).id
    jobs.clock.advance(1)
    other = jobs.submit(owner="user:u2", meta={"roomId": "99999999999"}).id

    assert [r["id"] for r in jobs.admin.recent(room_id="12345678901")] == [in_room]
    assert [r["id"] for r in jobs.admin.recent(owner="user:u2")] == [other]
    assert jobs.admin.recent(room_id="12345678901", owner="user:u2") == []


def test_operator_drain_runs_waiting_jobs_now(jobs: Jobs) -> None:
    jobs.block_slots()
    waiting = jobs.submit().id
    assert jobs.doc(waiting)["state"] == "queued"
    jobs.free_slots()

    outcome = jobs.admin.drain(seconds=2, actor="ops@example.com")

    assert outcome["ran"] == 1 and outcome["queuedBefore"] == 1 and outcome["queuedAfter"] == 0
    assert jobs.doc(waiting)["state"] == "done"
