"""A small thread-safe TTL cache with per-key single-flight loading.

Concurrent misses for the same key wait for one loader instead of all hitting
the database (thundering-herd protection); misses for different keys load in
parallel.
"""

from __future__ import annotations

import threading
import weakref
from typing import Callable, Generic, Hashable, TypeVar

from codeleaf.common.clock import Clock, SystemClock

V = TypeVar("V")


#: Every live cache of this process, for :func:`cache_stats` (weak: caches are never kept alive by it).
_LIVE: weakref.WeakSet[TTLCache] = weakref.WeakSet()


def cache_stats() -> dict[str, int]:
    """How many in-process caches exist and how many entries they hold (no keys or values)."""
    caches = list(_LIVE)
    return {"caches": len(caches), "entries": sum(c.size() for c in caches)}


class TTLCache(Generic[V]):
    def __init__(self, ttl_seconds: float, *, max_entries: int = 1024, clock: Clock | None = None) -> None:
        self._ttl = ttl_seconds
        self._max = max_entries
        self._clock = clock or SystemClock()
        self._entries: dict[Hashable, tuple[float, V]] = {}
        self._key_locks: dict[Hashable, threading.Lock] = {}
        self._lock = threading.Lock()
        _LIVE.add(self)

    def size(self) -> int:
        """Stored entries (expired ones included until they are evicted)."""
        return len(self._entries)

    def get(self, key: Hashable) -> V | None:
        with self._lock:
            entry = self._entries.get(key)
            if entry and entry[0] > self._clock.monotonic():
                return entry[1]
            return None

    def set(self, key: Hashable, value: V) -> None:
        with self._lock:
            if len(self._entries) >= self._max:
                self._evict_expired_or_oldest()
            self._entries[key] = (self._clock.monotonic() + self._ttl, value)

    def get_or_load(self, key: Hashable, loader: Callable[[], V]) -> V:
        cached = self.get(key)
        if cached is not None:
            return cached
        with self._lock:
            key_lock = self._key_locks.setdefault(key, threading.Lock())
        with key_lock:
            cached = self.get(key)
            if cached is not None:
                return cached
            value = loader()
            self.set(key, value)
            return value

    def invalidate(self, key: Hashable) -> None:
        with self._lock:
            self._entries.pop(key, None)

    def invalidate_prefix(self, prefix: tuple) -> None:
        """Drop every tuple key that starts with ``prefix``."""
        with self._lock:
            for key in [k for k in self._entries if isinstance(k, tuple) and k[:len(prefix)] == prefix]:
                del self._entries[key]

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()

    def _evict_expired_or_oldest(self) -> None:
        now = self._clock.monotonic()
        expired = [k for k, (exp, _) in self._entries.items() if exp <= now]
        for key in expired:
            del self._entries[key]
        if len(self._entries) >= self._max:
            oldest = min(self._entries, key=lambda k: self._entries[k][0])
            del self._entries[oldest]
