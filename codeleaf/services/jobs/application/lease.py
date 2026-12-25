"""Keeping a running job's lease alive while its handler works.

A claim holds a job (and its serial-key lock) for ``lease_seconds``. A handler
that runs longer than that would otherwise look abandoned: another worker
would claim the job and run it a second time. While a handler runs, the
keeper renews both leases every third of the lease, so only a worker that has
really died loses its job. Renewal stops as soon as the store reports the
lease gone (someone else took over) or the handler returns.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.services.jobs.application.ports import JobStore, SerialLocks, StoreUnavailable
from codeleaf.services.jobs.domain.model import Job

log = get_logger(__name__)


class LeaseKeeper:
    def __init__(self, store: JobStore, locks: SerialLocks, clock: Clock, *,
                 interval_seconds: float | None = None) -> None:
        self._store = store
        self._locks = locks
        self._clock = clock
        self._interval = interval_seconds

    @contextmanager
    def keep(self, job: Job, *, worker: str, lease_seconds: int) -> Iterator[None]:
        stop = threading.Event()
        interval = self._interval if self._interval is not None else max(1.0, lease_seconds / 3)
        thread = threading.Thread(target=self._renew_until, args=(stop, job, worker, lease_seconds, interval),
                                  name=f"lease-{job.id}", daemon=True)
        thread.start()
        try:
            yield
        finally:
            stop.set()
            thread.join(timeout=interval + 1)

    def _renew_until(self, stop: threading.Event, job: Job, worker: str, lease_seconds: int,
                     interval: float) -> None:
        while not stop.wait(interval):
            if not self.renew(job, worker=worker, lease_seconds=lease_seconds):
                return

    def renew(self, job: Job, *, worker: str, lease_seconds: int) -> bool:
        """Extend the job's lease (and its serial lock); False once it is lost."""
        lease_until = self._clock.now() + timedelta(seconds=lease_seconds)
        try:
            if not self._store.renew(job.id, worker=worker, lease_until=lease_until):
                log.warning("job_lease_lost", job_id=job.id, kind=job.kind)
                return False
            if job.serial_key:
                self._locks.renew(job.serial_key, owner=worker, lease_until=lease_until)
        except StoreUnavailable:  # keep trying: the store may come back before the lease runs out
            log.warning("job_lease_renewal_failed", job_id=job.id, kind=job.kind)
        return True
