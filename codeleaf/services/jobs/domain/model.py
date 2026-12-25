"""The job entity, its identity and the facts recorded when it finishes.

Pure Python: no I/O. State changes happen atomically in the repository; this
module decides *what* is written (a new job, a completion) and how ids and
dedupe keys are formed.
"""

from __future__ import annotations

import itertools
import secrets
import threading
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.ids import sha256_hex
from codeleaf.contracts.jobs import JobError, JobSpec, JobState

#: Finished jobs (and abandoned queued ones) are deleted after this long.
RETENTION = timedelta(days=3)


@dataclass(frozen=True)
class Job:
    id: str
    key: str
    kind: str
    payload: Mapping[str, Any]
    owner: str
    priority: int
    state: JobState
    created_at: datetime
    available_at: datetime
    lease_until: datetime
    expire_at: datetime
    attempts: int = 0
    serial_key: str | None = None
    supersede_scope: str | None = None
    meta: Mapping[str, Any] = field(default_factory=dict)
    worker: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    wait_ms: int | None = None
    run_ms: int | None = None
    result_json: str | None = None
    error: JobError | None = None
    last_error: str | None = None
    superseded_by: str | None = None

    @classmethod
    def new(cls, spec: JobSpec, *, job_id: str, now: datetime) -> Job:
        now = to_millis(now)  # what the store keeps, so in-memory and stored jobs compare equal
        return cls(
            id=job_id,
            key=dedupe_key(spec) or job_id,
            kind=spec.kind,
            payload=dict(spec.payload),
            owner=spec.owner,
            priority=int(spec.priority),
            state=JobState.QUEUED,
            created_at=now,
            available_at=now,
            lease_until=now,
            expire_at=now + RETENTION,
            serial_key=spec.serial_key or None,
            supersede_scope=spec.supersede_scope or None,
            meta=dict(spec.meta),
        )

    def rejected(self, error: JobError, *, now: datetime) -> Job:
        """This (not yet stored) job, failed before it could ever run."""
        return replace(self, state=JobState.FAILED, error=error, finished_at=now, wait_ms=0, run_ms=0)


def dedupe_key(spec: JobSpec) -> str | None:
    """Resubmissions with the same key, owner and kind are the same job."""
    if not spec.dedupe_key:
        return None
    return sha256_hex(f"{spec.owner}|{spec.kind}|{spec.dedupe_key}")


@dataclass(frozen=True)
class Completion:
    """What is recorded when a run ends the job (done or failed)."""

    state: JobState
    finished_at: datetime
    wait_ms: int
    run_ms: int
    expire_at: datetime
    result_json: str | None = None
    error: JobError | None = None
    last_error: str | None = None

    @classmethod
    def of(cls, job: Job, *, now: datetime, state: JobState, result_json: str | None = None,
           error: JobError | None = None, last_error: str | None = None) -> Completion:
        now = to_millis(now)
        started = job.started_at or now
        return cls(
            state=state,
            finished_at=now,
            wait_ms=max(0, _ms(started - job.created_at)),
            run_ms=max(0, _ms(now - started)),
            expire_at=now + RETENTION,
            result_json=result_json,
            error=error,
            last_error=last_error,
        )


def _ms(delta: timedelta) -> int:
    return int(delta.total_seconds() * 1000)


def to_millis(moment: datetime) -> datetime:
    """Truncate to millisecond precision, as BSON dates are."""
    return moment.replace(microsecond=moment.microsecond // 1000 * 1000)


class JobIdGenerator:
    """``job_<hex>`` ids that sort by creation time.

    Ids break ties between jobs created in the same millisecond, so claim
    order and queue positions are total and deterministic: 12 hex digits of
    milliseconds, a per-generator sequence, then randomness.
    """

    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        self._sequence = itertools.count()
        self._lock = threading.Lock()

    def next(self) -> str:
        millis = int(self._clock.timestamp() * 1000)
        with self._lock:
            sequence = next(self._sequence) % 0x1000000
        return f"job_{millis:012x}{sequence:06x}{secrets.token_hex(5)}"
