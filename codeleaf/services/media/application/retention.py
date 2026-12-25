"""Deletes expired media.

Item records expire through a TTL index, but GridFS chunks cannot, so an
opportunistic sweep removes expired files (found through their own metadata,
even when the item record is already gone). Each instance sweeps at most once
per interval.
"""

from __future__ import annotations

import threading

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.services.media.application.ports import BlobStore, MediaItemRepository

log = get_logger(__name__)


class RetentionSweeper:
    BATCH = 500

    def __init__(self, blobs: BlobStore, items: MediaItemRepository, clock: Clock, *,
                 interval_seconds: float) -> None:
        self._blobs = blobs
        self._items = items
        self._clock = clock
        self._interval = interval_seconds
        self._last_run = float("-inf")
        self._lock = threading.Lock()

    def maybe_sweep(self) -> int:
        """Sweep if the interval has passed since this instance last did; never raises."""
        with self._lock:
            if self._clock.monotonic() - self._last_run < self._interval:
                return 0
            self._last_run = self._clock.monotonic()
        try:
            return self.sweep()
        except Exception:  # noqa: BLE001 - housekeeping must never fail an upload
            log.warning("media_sweep_failed", exc_info=True)
            return 0

    def sweep(self) -> int:
        now = self._clock.now()
        expired = set(self._blobs.expired_ids(now, limit=self.BATCH)) | set(
            self._items.expired_ids(now, limit=self.BATCH))
        for media_id in expired:
            self._blobs.delete(media_id)
            self._items.delete(media_id)
        if expired:
            log.info("media_swept", count=len(expired))
        return len(expired)
