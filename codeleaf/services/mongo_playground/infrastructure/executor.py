"""Bounded, time-limited execution of query work on worker threads."""

from __future__ import annotations

import contextvars
import threading
from concurrent.futures import Future
from concurrent.futures import TimeoutError as FutureTimeout
from typing import Callable, TypeVar

from codeleaf.common.errors import ServiceUnavailable
from codeleaf.services.mongo_playground.application.ports import ExecutionTimedOut

T = TypeVar("T")


class ThreadedQueryExecutor:
    """At most ``concurrency`` queries run at once; waiting callers give up
    after ``queue_timeout`` seconds (503). Each query gets ``timeout`` seconds
    of wall-clock time. A query that overruns keeps its slot until its thread
    really finishes, so runaway work can never exceed the concurrency bound.
    """

    def __init__(self, concurrency: int, queue_timeout: float) -> None:
        self._slots = threading.BoundedSemaphore(max(1, concurrency))
        self._queue_timeout = queue_timeout

    def submit(self, work: Callable[[], T], *, timeout: float) -> T:
        if not self._slots.acquire(timeout=self._queue_timeout):
            raise ServiceUnavailable("The query runner is busy. Please try again in a moment.",
                                     details={"retryAfter": 1})
        future: Future = Future()
        context = contextvars.copy_context()

        def run() -> None:
            try:
                future.set_result(context.run(work))
            except BaseException as exc:  # noqa: BLE001 - re-raised in the caller's thread
                future.set_exception(exc)
            finally:
                self._slots.release()

        threading.Thread(target=run, name="mongo-query", daemon=True).start()
        try:
            return future.result(timeout=timeout)
        except FutureTimeout as exc:
            raise ExecutionTimedOut() from exc
