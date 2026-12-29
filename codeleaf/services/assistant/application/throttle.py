"""Caps concurrent upstream calls and spaces their starts.

Bug fix: the old code slept *while holding* a global lock, so one waiting
request blocked every other request from even computing its turn. Here each
caller reserves its start time under the lock (a few microseconds) and sleeps
outside it.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager

from codeleaf.common.clock import Clock
from codeleaf.services.assistant.domain.errors import ProviderUnavailable


class Throttle:
    def __init__(self, *, max_concurrent: int, min_interval: float, clock: Clock,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        self._slots = threading.BoundedSemaphore(max(1, max_concurrent))
        self._interval = max(0.0, min_interval)
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        self._next_start = float("-inf")

    @contextmanager
    def slot(self, provider: str, *, timeout: float, on_wait: Callable[[], None] | None = None) -> Iterator[None]:
        """``on_wait`` is called when every slot is taken, before waiting up to ``timeout`` seconds for one."""
        if not self._slots.acquire(blocking=False):
            if on_wait is not None:
                on_wait()
            if not self._slots.acquire(timeout=max(0.0, timeout)):
                raise ProviderUnavailable(provider, "busy")
        try:
            wait = self._reserve_start()
            if wait > 0:
                self._sleep(wait)
            yield
        finally:
            self._slots.release()

    def _reserve_start(self) -> float:
        with self._lock:
            now = self._clock.monotonic()
            start = max(now, self._next_start)
            self._next_start = start + self._interval
        return start - now
