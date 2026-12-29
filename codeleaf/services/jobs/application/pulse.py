"""How busy the queue is right now, read rarely and shared.

One small query answers both questions asked of the queue under load: how long
a waiting job still has to wait (:class:`WaitEstimator`) and how much room
callers should get (the platform's rate limits, through ``read_load``).
"""

from __future__ import annotations

import threading
from datetime import timedelta

from codeleaf.common.clock import Clock
from codeleaf.common.load import LoadSignals
from codeleaf.common.logging import get_logger
from codeleaf.services.jobs.application.ports import QueueActivityReader
from codeleaf.services.jobs.application.settings_service import QueueSettingsService
from codeleaf.services.jobs.domain.estimate import QueueActivity, backlog_seconds, wait_seconds, whole_seconds

log = get_logger(__name__)


class QueuePulse:
    """The queue's activity, at most ``max_age`` seconds old. A ``common.load.LoadSource``."""

    #: How far back finished jobs count towards the average run and wait times.
    RECENT = timedelta(minutes=2)

    def __init__(self, reader: QueueActivityReader, settings: QueueSettingsService, clock: Clock, *,
                 max_age: float = 2.0) -> None:
        self._reader = reader
        self._settings = settings
        self._clock = clock
        self._max_age = max_age
        self._lock = threading.Lock()
        self._activity: QueueActivity | None = None
        self._read_at = float("-inf")

    @property
    def slots(self) -> int:
        return self._settings.current().slots

    def activity(self) -> QueueActivity:
        """May raise ``StoreUnavailable``."""
        with self._lock:
            if self._activity is not None and self._clock.monotonic() - self._read_at < self._max_age:
                return self._activity
        now = self._clock.now()
        activity = self._reader.activity(now=now, since=now - self.RECENT)
        with self._lock:
            self._activity, self._read_at = activity, self._clock.monotonic()
        return activity

    def read_load(self) -> LoadSignals | None:
        settings = self._settings.current()
        if not settings.enabled:  # jobs run inline: there is no shared capacity to measure
            return None
        activity = self.activity()
        wait = backlog_seconds(ahead=activity.queued, running=activity.running, slots=settings.slots,
                               average_run_ms=activity.average_run_ms)
        return LoadSignals(queued=activity.queued, running=activity.running, slots=settings.slots,
                           expected_wait_seconds=round(wait, 1), average_wait_ms=activity.average_wait_ms,
                           average_run_ms=activity.average_run_ms)


class WaitEstimator:
    """Whole seconds until a job at a queue position starts; None when it cannot be told."""

    def __init__(self, pulse: QueuePulse) -> None:
        self._pulse = pulse

    def seconds(self, position: int) -> int | None:
        try:
            activity = self._pulse.activity()
            waiting = max(activity.queued, position + 1)  # the shared reading may be older than this job
            return whole_seconds(wait_seconds(waiting=waiting, running=activity.running, slots=self._pulse.slots,
                                              average_run_ms=activity.average_run_ms))
        except Exception as exc:  # noqa: BLE001 - an estimate must never fail the poll it decorates
            log.warning("queue_wait_estimate_unavailable", error=str(exc)[:200])
            return None
