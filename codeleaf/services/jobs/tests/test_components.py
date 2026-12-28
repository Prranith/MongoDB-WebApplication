"""Components in isolation: registry, ids, codec, degraded store handling."""

from __future__ import annotations

from datetime import timedelta
from unittest.mock import MagicMock

import mongomock
import pytest
from pymongo.errors import ServerSelectionTimeoutError

from codeleaf.common.clock import FrozenClock
from codeleaf.common.live_settings import LiveSettings
from codeleaf.app.testing import Harness
from codeleaf.contracts.jobs import JobHandlerRegistry, JobQueue, JobsAdmin, JobSpec, JobState
from codeleaf.services.jobs.application.drainer import Drainer, WorkerTokens
from codeleaf.services.jobs.application.execution import HandlerExecutor
from codeleaf.services.jobs.application.inline import InlineRunner
from codeleaf.services.jobs.application.ports import StoreUnavailable
from codeleaf.services.jobs.application.queue_service import JobQueueService
from codeleaf.services.jobs.application.registry import HandlerRegistry
from codeleaf.services.jobs.application.runner import JobRunner
from codeleaf.services.jobs.application.settings_service import QueueSettingsService
from codeleaf.services.jobs.domain.model import JobIdGenerator
from codeleaf.services.jobs.domain.policies import ResultCodec, ResultTooLarge, RetryPolicy
from codeleaf.services.jobs.domain.settings import QueueSettings
from codeleaf.services.jobs.infrastructure.mongo_locks import MongoSerialLocks
from codeleaf.services.jobs.infrastructure.mongo_repository import open_job_stores
from codeleaf.services.jobs.infrastructure.settings_store import LiveSettingsStore


class UnreachableStore:
    """A job store whose database is down: every call fails."""

    def __getattr__(self, name: str):
        def fail(*args, **kwargs):
            raise StoreUnavailable()
        return fail


def _queue(store, registry: HandlerRegistry, clock: FrozenClock, *, db=None,
           sleeper=lambda seconds: None, run_jobs: bool = True) -> JobQueueService:
    db = db if db is not None else mongomock.MongoClient(tz_aware=True)["jobs"]
    settings = QueueSettingsService(LiveSettingsStore(LiveSettings(db["settings"], "queue", clock=clock)),
                                    QueueSettings(), start_window_seconds=1)
    executor = HandlerExecutor(registry)
    ids = JobIdGenerator(clock)
    runner = JobRunner(store, MongoSerialLocks(db["locks"]), executor, clock)
    drainer = Drainer(store, runner, settings, clock, WorkerTokens("test"), enabled=run_jobs)
    return JobQueueService(store, drainer, InlineRunner(executor, ids, clock), settings, registry, ids, clock,
                           sleeper=sleeper)


def test_the_module_provides_all_three_contracts(harness: Harness) -> None:
    for contract in (JobQueue, JobHandlerRegistry, JobsAdmin):
        assert harness.container.has(contract)


def test_registry_refuses_duplicates_and_malformed_kinds() -> None:
    registry = HandlerRegistry()
    registry.register("exam.grade", lambda ctx: None)

    with pytest.raises(ValueError):
        registry.register("exam.grade", lambda ctx: None)
    for bad in ("", "Exam.Grade", "has space", "9lives"):
        with pytest.raises(ValueError):
            registry.register(bad, lambda ctx: None)
    with pytest.raises(TypeError):
        registry.register("not.callable", "nope")  # type: ignore[arg-type]
    assert registry.kinds() == ["exam.grade"]


def test_ids_sort_by_creation_even_within_one_millisecond() -> None:
    clock = FrozenClock(1_700_000_000)
    ids = JobIdGenerator(clock)
    first, second = ids.next(), ids.next()
    clock.advance(0.001)
    third = ids.next()

    assert first < second < third
    assert all(i.startswith("job_") and all(c in "0123456789abcdef" for c in i[4:]) for i in (first, second))


def test_result_codec_caps_size_and_normalises_values() -> None:
    codec = ResultCodec(limit_bytes=10)
    assert codec.normalise({"a": 1}) == ('{"a":1}', {"a": 1})
    with pytest.raises(ResultTooLarge):
        codec.encode({"text": "too long for ten bytes"})


def test_retry_backoff_grows_with_each_attempt() -> None:
    policy = RetryPolicy()
    assert [policy.delay(n) for n in (1, 2, 3)] == [5.0, 10.0, 15.0]
    assert policy.may_retry(2, 3) and not policy.may_retry(3, 3)


def test_an_unreachable_store_degrades_to_an_inline_run() -> None:
    registry = HandlerRegistry()
    registry.register("test.echo", lambda ctx: {"payload": dict(ctx.payload)})
    queue = _queue(UnreachableStore(), registry, FrozenClock())

    view = queue.submit(JobSpec(kind="test.echo", payload={"a": 1}, owner="user:u1"))

    assert view.state is JobState.DONE and view.result == {"payload": {"a": 1}}
    with pytest.raises(StoreUnavailable) as error:
        queue.get(view.id, owner="user:u1")
    assert error.value.status == 503


def test_driver_connection_errors_become_store_unavailable() -> None:
    collection = MagicMock()
    collection.find_one.side_effect = ServerSelectionTimeoutError("no servers")
    collection.find_one_and_update.side_effect = ServerSelectionTimeoutError("no servers")

    with pytest.raises(StoreUnavailable):
        open_job_stores(collection).store.find("job_1")
    with pytest.raises(StoreUnavailable):
        MongoSerialLocks(collection).acquire("k", owner="w", now=FrozenClock().now(), lease_until=FrozenClock().now())


def test_a_waiting_submitter_gets_its_result_once_the_job_can_run() -> None:
    """The wait loop keeps trying (through the injected sleeper) until the job runs."""
    clock = FrozenClock()
    registry = HandlerRegistry()
    registry.register("test.echo", lambda ctx: {"ok": True})
    db = mongomock.MongoClient(tz_aware=True)["jobs"]
    db["locks"].insert_one({"_id": "busy", "owner": "other", "leaseUntil": clock.now() + timedelta(seconds=2)})
    queue = _queue(open_job_stores(db["jobs"]).store, registry, clock, db=db,
                   sleeper=lambda seconds: clock.advance(0.5))

    view = queue.submit(JobSpec(kind="test.echo", payload={}, owner="user:u1", serial_key="busy"), wait_seconds=5)

    assert view.state is JobState.DONE and view.result == {"ok": True}
    assert db["locks"].count_documents({}) == 0


def test_a_submitter_stops_waiting_at_its_deadline() -> None:
    clock = FrozenClock()
    registry = HandlerRegistry()
    registry.register("test.echo", lambda ctx: {"ok": True})
    db = mongomock.MongoClient(tz_aware=True)["jobs"]
    db["locks"].insert_one({"_id": "busy", "owner": "other", "leaseUntil": clock.now() + timedelta(hours=1)})
    queue = _queue(open_job_stores(db["jobs"]).store, registry, clock, db=db,
                   sleeper=lambda seconds: clock.advance(seconds))

    started = clock.monotonic()
    view = queue.submit(JobSpec(kind="test.echo", payload={}, owner="user:u1", serial_key="busy"), wait_seconds=3)

    assert view.state is JobState.QUEUED and view.position == 0
    assert 3 <= clock.monotonic() - started < 4


def _running_job(serial_key: str | None = "exam:r1"):
    from codeleaf.services.jobs.domain.model import Job
    clock = FrozenClock()
    db = mongomock.MongoClient(tz_aware=True)["jobs"]
    store, locks = open_job_stores(db["jobs"]).store, MongoSerialLocks(db["locks"])
    job = Job.new(JobSpec(kind="test.slow", payload={}, owner="system", serial_key=serial_key),
                  job_id="job_slow1", now=clock.now())
    store.insert(job)
    claimed = store.claim(worker="w1", now=clock.now(), lease_until=clock.now() + timedelta(seconds=30))
    if serial_key:
        assert locks.acquire(serial_key, owner="w1", now=clock.now(),
                             lease_until=clock.now() + timedelta(seconds=30))
    return clock, db, store, locks, claimed


def test_a_running_jobs_lease_and_lock_are_renewed_while_it_works() -> None:
    from codeleaf.services.jobs.application.lease import LeaseKeeper
    clock, db, store, locks, job = _running_job()
    clock.advance(25)
    assert LeaseKeeper(store, locks, clock).renew(job, worker="w1", lease_seconds=30)
    from codeleaf.services.jobs.domain.model import to_millis
    expected = to_millis(clock.now() + timedelta(seconds=30))
    assert db["jobs"].find_one({"_id": job.id})["leaseUntil"] == expected
    assert db["locks"].find_one({"_id": "exam:r1"})["leaseUntil"] == expected


def test_renewal_stops_once_another_worker_holds_the_job() -> None:
    from codeleaf.services.jobs.application.lease import LeaseKeeper
    clock, db, store, locks, job = _running_job(serial_key=None)
    db["jobs"].update_one({"_id": job.id}, {"$set": {"worker": "w2"}})
    assert not LeaseKeeper(store, locks, clock).renew(job, worker="w1", lease_seconds=30)


def test_the_keeper_renews_in_the_background_until_the_handler_returns() -> None:
    import time
    from codeleaf.services.jobs.application.lease import LeaseKeeper
    clock, db, store, locks, job = _running_job(serial_key=None)
    keeper = LeaseKeeper(store, locks, clock, interval_seconds=0.01)
    with keeper.keep(job, worker="w1", lease_seconds=30):
        clock.advance(100)
        time.sleep(0.1)
    renewed = db["jobs"].find_one({"_id": job.id})["leaseUntil"]
    from codeleaf.services.jobs.domain.model import to_millis
    assert renewed == to_millis(clock.now() + timedelta(seconds=30))
    clock.advance(100)
    time.sleep(0.05)
    assert db["jobs"].find_one({"_id": job.id})["leaseUntil"] == renewed  # stopped with the handler


def test_a_store_outage_does_not_end_renewal() -> None:
    from codeleaf.services.jobs.application.lease import LeaseKeeper
    clock, _, _, locks, job = _running_job(serial_key=None)
    assert LeaseKeeper(UnreachableStore(), locks, clock).renew(job, worker="w1", lease_seconds=30)


def test_a_deployment_that_does_not_run_jobs_leaves_them_queued_for_one_that_does() -> None:
    """CODELEAF_RUN_JOBS=0 (a deployment without the code runtimes): polls and drains claim nothing."""
    clock = FrozenClock()
    registry = HandlerRegistry()
    registry.register("test.echo", lambda ctx: {"ok": True})
    db = mongomock.MongoClient(tz_aware=True)["jobs"]
    store = open_job_stores(db["jobs"]).store
    idle = _queue(store, registry, clock, db=db, run_jobs=False, sleeper=lambda seconds: clock.advance(seconds))

    queued = idle.submit(JobSpec(kind="test.echo", payload={}, owner="user:u1"), wait_seconds=1)
    assert queued.state is JobState.QUEUED
    assert idle.drain(seconds=1) == 0
    assert idle.poll(queued.id, owner="user:u1", seconds=1).state is JobState.QUEUED
    assert db["jobs"].find_one({"_id": queued.id})["attempts"] == 0

    worker = _queue(store, registry, clock, db=db)
    assert worker.poll(queued.id, owner="user:u1").state is JobState.DONE


def test_the_run_jobs_switch_is_read_from_the_environment() -> None:
    from codeleaf.common.config import Env
    from codeleaf.services.jobs.config import JobsConfig

    assert JobsConfig.from_env(Env({})).run_jobs is True
    assert JobsConfig.from_env(Env({"CODELEAF_RUN_JOBS": "0"})).run_jobs is False
