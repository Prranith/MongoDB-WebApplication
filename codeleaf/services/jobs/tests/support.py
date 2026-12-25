"""Helpers shared by the jobs tests."""

from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta
from typing import Any

from pymongo.collection import Collection

from codeleaf.common.ids import short_hex
from codeleaf.app.testing import Harness
from codeleaf.contracts.jobs import JobHandlerRegistry, JobQueue, JobsAdmin, JobSpec, Priority


class Jobs:
    """Test helper around a harness running only the jobs service."""

    def __init__(self, harness: Harness) -> None:
        self.h = harness
        self.registry: JobHandlerRegistry = harness.container.resolve(JobHandlerRegistry)
        self.queue: JobQueue = harness.container.resolve(JobQueue)
        self.admin: JobsAdmin = harness.container.resolve(JobsAdmin)
        db = harness.mongo.database("codeleaf_jobs")
        self.collection: Collection = db["jobs"]
        self.locks: Collection = db["locks"]

    @property
    def clock(self):
        return self.h.clock

    def handler(self, kind: str) -> Callable[[Callable], Callable]:
        def wrap(fn: Callable) -> Callable:
            self.registry.register(kind, fn)
            return fn
        return wrap

    def spec(self, kind: str = "test.echo", owner: str = "user:u1", **options: Any) -> JobSpec:
        payload = options.pop("payload", {"n": 1})
        return JobSpec(kind=kind, payload=payload, owner=owner, **options)

    def submit(self, kind: str = "test.echo", owner: str = "user:u1", wait: float = 0.0, **options: Any):
        return self.queue.submit(self.spec(kind, owner, **options), wait_seconds=wait)

    def doc(self, job_id: str) -> dict:
        return self.collection.find_one({"_id": job_id})

    def block_slots(self) -> None:
        """Fill every slot: one slot, held by a job running elsewhere."""
        self.admin.update_settings({"slots": 1}, actor="test")
        now = self.clock.now()
        self.collection.insert_one({
            "_id": f"job_blocker{short_hex(6)}", "key": short_hex(16), "kind": "test.blocker", "payload": {},
            "owner": "system", "priority": int(Priority.INTERACTIVE), "state": "running", "attempts": 1,
            "createdAt": now, "availableAt": now, "leaseUntil": now + timedelta(hours=1),
            "expireAt": now + timedelta(days=1), "worker": "elsewhere"})

    def free_slots(self) -> None:
        self.collection.delete_many({"kind": "test.blocker"})
        self.admin.update_settings({"slots": None}, actor="test")
