"""Job indexes are created lazily, once, on first use (LazyIndexes)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

import mongomock

from codeleaf.services.jobs.infrastructure.documents import from_document
from codeleaf.services.jobs.infrastructure.mongo_locks import MongoSerialLocks
from codeleaf.services.jobs.infrastructure.mongo_repository import JOB_INDEXES, open_job_stores


def _db():
    return mongomock.MongoClient(tz_aware=True)["codeleaf_jobs"]


def test_the_repository_touches_nothing_until_first_use() -> None:
    db = _db()
    repo = open_job_stores(db["jobs"]).store
    assert db.list_collection_names() == []

    assert repo.find("missing") is None

    names = set(db["jobs"].index_information())
    assert {options["name"] for _, options in JOB_INDEXES} <= names
    assert "expireAt_ttl" in names
    assert db["jobs"].index_information()["dedupe_key"].get("unique") is True


def test_serial_locks_create_their_lease_ttl_index_on_first_acquire() -> None:
    db = _db()
    locks = MongoSerialLocks(db["serial_locks"])
    assert db.list_collection_names() == []

    now = datetime.now(UTC)
    assert locks.acquire("k", owner="a", now=now, lease_until=now + timedelta(seconds=30)) is True

    info = db["serial_locks"].index_information()
    assert info["leaseUntil_ttl"]["expireAfterSeconds"] == 0
    assert locks.acquire("k", owner="b", now=now, lease_until=now + timedelta(seconds=30)) is False


def test_stored_times_are_read_as_aware_utc() -> None:
    naive = datetime(2026, 1, 2, 3, 4, 5)
    offset = datetime(2026, 1, 2, 8, 34, 5, tzinfo=timezone(timedelta(hours=5, minutes=30)))
    job = from_document({"_id": "j1", "createdAt": naive, "startedAt": offset})

    assert job.created_at == naive.replace(tzinfo=UTC)
    assert job.created_at.tzinfo is UTC
    assert job.started_at == offset and job.started_at.tzinfo is UTC
    assert job.finished_at is None


def test_role_adapters_share_one_collection_and_one_index_guard() -> None:
    db = _db()
    stores = open_job_stores(db["jobs"])
    assert stores.store._jobs is stores.stats._jobs is stores.admin._jobs

    assert stores.stats.counts_by_state() == {}      # a read through any role prepares the indexes
    assert {options["name"] for _, options in JOB_INDEXES} <= set(db["jobs"].index_information())
    assert stores.admin.requeue("missing", now=datetime.now(UTC), actor="ops") is None
