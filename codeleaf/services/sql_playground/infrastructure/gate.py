"""Bounds how many SQL scripts run at once in this process."""

from __future__ import annotations

import threading
from contextlib import contextmanager
from typing import Iterator

from codeleaf.common.errors import ServiceUnavailable


class SemaphoreGate:
    def __init__(self, concurrency: int, queue_timeout: float) -> None:
        self._slots = threading.BoundedSemaphore(max(1, concurrency))
        self._queue_timeout = queue_timeout

    @contextmanager
    def slot(self) -> Iterator[None]:
        if not self._slots.acquire(timeout=self._queue_timeout):
            raise ServiceUnavailable("The SQL runner is busy. Please try again in a moment.",
                                     details={"retryAfter": 1})
        try:
            yield
        finally:
            self._slots.release()
