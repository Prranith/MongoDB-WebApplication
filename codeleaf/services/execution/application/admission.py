"""Admission control: bounds how many programs run at once on this instance."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager


class AdmissionControl:
    def __init__(self, slots: int) -> None:
        self._capacity = max(1, int(slots))
        self._slots = threading.BoundedSemaphore(self._capacity)

    @property
    def capacity(self) -> int:
        return self._capacity

    @contextmanager
    def slot(self, timeout: float) -> Iterator[bool]:
        acquired = self._slots.acquire(timeout=max(0.0, timeout))
        try:
            yield acquired
        finally:
            if acquired:
                self._slots.release()
