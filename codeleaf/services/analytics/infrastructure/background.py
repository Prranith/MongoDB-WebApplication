"""A thread-pool ``BackgroundExecutor`` for analytics writes (an Adapter over ``ThreadPoolExecutor``)."""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

from codeleaf.common.logging import get_logger

log = get_logger(__name__)


class BackgroundRunner:
    """Runs small fire-and-forget writes on a bounded pool; failures are logged."""

    def __init__(self, workers: int = 2) -> None:
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="analytics")

    def __call__(self, work: Callable[[], None]) -> None:
        def guarded() -> None:
            try:
                work()
            except Exception:  # noqa: BLE001 - analytics must never break a request
                log.warning("analytics_write_failed", exc_info=True)

        self._pool.submit(guarded)
