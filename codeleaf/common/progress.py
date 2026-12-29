"""Progress reporting for long operations, decoupled from transport.

Deep code (a compiler, a grader) calls ``progress.report(...)`` or
``with progress.span(...)``. If the current request is streaming progress the
events reach the client; otherwise the calls do nothing. The reporter is
carried in a ``ContextVar`` (Ambient Context) so no layer has to pass it
down explicitly; the reporter itself owns its range nesting (``span``).
"""

from __future__ import annotations

import contextvars
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field

_current: contextvars.ContextVar[ProgressReporter | None] = contextvars.ContextVar("progress", default=None)


@dataclass
class ProgressEvent:
    percent: int
    label: str
    detail: str = ""
    stage: str = ""
    elapsed_ms: int = 0
    scope: str = ""     # which part of a larger operation this is ("Reference solution"), when it has parts
    wait_seconds: int | None = None  # how long this stage is expected to last from now, for the client to count down

    def to_dict(self) -> dict:
        event = {"type": "progress", "percent": self.percent, "label": self.label, "detail": self.detail,
                 "stage": self.stage, "elapsedMs": self.elapsed_ms}
        if self.scope:
            event["scope"] = self.scope
        if self.wait_seconds is not None:
            event["waitSeconds"] = self.wait_seconds
        return event


@dataclass
class ProgressReporter:
    """Maps nested spans onto one monotonic 0-100 scale.

    The reporter owns all of its state (the current range and scope, and the last
    percent) and guards it with one lock; the sink is called outside the lock.
    """

    sink: Callable[[ProgressEvent], None]
    _started: float = field(default_factory=time.monotonic)
    _range: tuple[float, float] = (0.0, 100.0)
    _scope: str = ""
    _details: bool = True
    _last: int = 0
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def report(self, fraction: float, label: str, detail: str = "", stage: str = "",
               wait_seconds: int | None = None) -> None:
        with self._lock:
            low, high = self._range
            percent = max(int(low + (high - low) * max(0.0, min(1.0, fraction))), self._last)
            self._last = percent
            scope = self._scope
            detail = detail if self._details else ""
        self.sink(ProgressEvent(percent, label, detail, stage, int((time.monotonic() - self._started) * 1000),
                                scope, wait_seconds))

    @contextmanager
    def span(self, start: float, end: float, scope: str = "", *, details: bool = True) -> Iterator[None]:
        """Map the block's own 0..1 progress onto ``start..end`` of the current range.

        ``scope`` names the part of the operation the block is (kept from the outer span when empty).
        ``details=False`` reports the block's stages without their details, for work whose
        figures the user must not see (row counts while an answer is graded).
        """
        with self._lock:
            outer = (self._range, self._scope, self._details)
            low, high = self._range
            self._scope = scope or self._scope
            self._details = self._details and details
            self._range = (low + (high - low) * start, low + (high - low) * end)
        try:
            yield
        finally:
            with self._lock:
                self._range, self._scope, self._details = outer


def activate(reporter: ProgressReporter) -> contextvars.Token:
    return _current.set(reporter)


def deactivate(token: contextvars.Token) -> None:
    _current.reset(token)


def report(fraction: float, label: str, detail: str = "", stage: str = "", wait_seconds: int | None = None) -> None:
    reporter = _current.get()
    if reporter is not None:
        reporter.report(fraction, label, detail, stage, wait_seconds)


def active() -> bool:
    """Whether anyone is listening (for callers that would do extra work only to describe a stage)."""
    return _current.get() is not None


@contextmanager
def span(start: float, end: float, scope: str = "", *, details: bool = True) -> Iterator[None]:
    """Run a block whose own 0..1 progress maps onto ``start..end`` of the parent."""
    reporter = _current.get()
    if reporter is None:
        yield
        return
    with reporter.span(start, end, scope, details=details):
        yield
