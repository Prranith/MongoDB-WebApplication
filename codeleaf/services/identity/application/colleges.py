"""The college directory offered at sign-up: a curated list plus user additions."""

from __future__ import annotations

from codeleaf.common.cache import TTLCache
from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.services.identity.application.ports import CollegeSource, CollegeStore

log = get_logger(__name__)

OTHER_VALUE = "__other__"
_CACHE_KEY = "all"


class CollegeDirectory:
    def __init__(self, source: CollegeSource, store: CollegeStore, clock: Clock, *, cache_seconds: float) -> None:
        self._source = source
        self._store = store
        self._clock = clock
        self._cache: TTLCache[tuple[str, ...]] = TTLCache(cache_seconds, max_entries=1, clock=clock)

    def names(self) -> tuple[str, ...]:
        return self._cache.get_or_load(_CACHE_KEY, self._load)

    def remember(self, name: str) -> None:
        """Keep a college a user typed in, so later users can pick it."""
        name = name.strip()[:180]
        if len(name) < 2 or name == OTHER_VALUE:
            return
        if name.casefold() in {known.casefold() for known in self.names()}:
            return
        try:
            self._store.remember(name, self._clock.now())
            self._cache.invalidate(_CACHE_KEY)
        except Exception:  # noqa: BLE001 - a directory nicety must not fail sign-up
            log.warning("college_remember_failed", exc_info=True)

    def _load(self) -> tuple[str, ...]:
        names = set(self._source.names())
        try:
            names.update(self._store.names())
        except Exception:  # noqa: BLE001 - fall back to the curated list
            log.warning("college_store_unavailable", exc_info=True)
        return tuple(sorted(names, key=str.casefold))
