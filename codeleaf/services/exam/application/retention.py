"""Keeps a room's data alive while it is used; TTL indexes delete it afterwards."""

from __future__ import annotations

import threading
from datetime import datetime

from codeleaf.common.cache import TTLCache
from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.services.exam.application.ports import RoomDataStore
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.retention import RetentionPolicy

log = get_logger(__name__)

#: How many rooms the touch throttle remembers; past it the oldest entry is dropped (it just touches again).
MAX_TRACKED_ROOMS = 10_000


class RetentionKeeper:
    """Moves every record of a room to ``max(now, floor) + retention``, at most
    once per ``touch_interval`` per room per instance (the throttle state lives
    in this object, created once by the module).

    The throttle is a bounded TTL cache (Throttle over the kernel ``TTLCache``):
    an expired or evicted entry only means "touch again", so memory stays
    bounded however many rooms a long-lived process sees.
    """

    def __init__(self, store: RoomDataStore, policy: RetentionPolicy, clock: Clock, *,
                 touch_interval_seconds: float, max_tracked_rooms: int = MAX_TRACKED_ROOMS) -> None:
        self._store = store
        self._policy = policy
        self._clock = clock
        self._touched: TTLCache[bool] = TTLCache(touch_interval_seconds, max_entries=max_tracked_rooms, clock=clock)
        self._lock = threading.Lock()   # keeps the check-and-set atomic

    def expire_at(self, exam: Exam | None = None) -> datetime:
        return self._policy.expire_at(self._clock.now(), exam.retention_floor() if exam else None)

    def touch(self, exam: Exam, *, force: bool = False) -> None:
        with self._lock:
            if not force and self._touched.get(exam.room_id) is not None:
                return
            self._touched.set(exam.room_id, True)
        try:
            self._store.extend_retention(exam.room_id, self.expire_at(exam))
        except Exception:  # noqa: BLE001 - retention must never fail a request; retried next use
            self._touched.invalidate(exam.room_id)
            log.warning("exam_retention_touch_failed", room_id=exam.room_id, exc_info=True)

    def forget(self, room_id: str) -> None:
        self._touched.invalidate(room_id)
