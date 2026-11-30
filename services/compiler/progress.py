"""Live progress for code execution requests.

Execution code reports what it is actually doing (preparing a runtime,
compiling, running test case i of n, falling back to an external provider)
through :func:`report`. When a request asked for a progress stream, the
reports are forwarded to the browser; otherwise :func:`report` is a no-op.

Percentages are monotonic and can be nested: ``with span(0, 50, "Your
program")`` maps a whole execution's 0-100% into the first half of the bar,
which is how a custom-input check shows the student's run and the reference
run as one continuous bar.
"""

from __future__ import annotations

import contextvars
import threading
import time
from contextlib import contextmanager
from typing import Callable, Optional

_current: contextvars.ContextVar = contextvars.ContextVar("codeleaf_progress", default=None)


class Progress:
    def __init__(self, emit: Callable[[dict], None]):
        self._emit = emit
        self._lock = threading.Lock()
        self._started = time.monotonic()
        self._percent = 0.0
        self._spans: list[tuple[float, float, str]] = [(0.0, 100.0, "")]

    @property
    def percent(self) -> float:
        return self._percent

    def update(self, percent: float, label: str, detail: str = "", stage: str = "") -> None:
        with self._lock:
            start, end, scope = self._spans[-1]
            local = min(100.0, max(0.0, float(percent)))
            value = start + (end - start) * local / 100.0
            # A bar that moves backwards looks broken; hold the furthest point.
            value = max(self._percent, min(100.0, value))
            self._percent = value
            event = {
                "type": "progress",
                "percent": round(value, 1),
                "label": str(label or ""),
                "detail": str(detail or "")[:400],
                "stage": stage or "",
                "scope": scope,
                "elapsedMs": int((time.monotonic() - self._started) * 1000),
            }
        try:
            self._emit(event)
        except Exception:
            pass

    @contextmanager
    def span(self, start: float, end: float, scope: str = ""):
        with self._lock:
            outer_start, outer_end, outer_scope = self._spans[-1]
            width = outer_end - outer_start
            absolute = (outer_start + width * start / 100.0, outer_start + width * end / 100.0)
            self._spans.append((absolute[0], absolute[1], scope or outer_scope))
        try:
            yield self
        finally:
            with self._lock:
                self._spans.pop()


def activate(progress: Progress):
    return _current.set(progress)


def deactivate(token) -> None:
    _current.reset(token)


def current() -> Optional[Progress]:
    return _current.get()


def report(percent: float, label: str, detail: str = "", stage: str = "") -> None:
    progress = _current.get()
    if progress is not None:
        progress.update(percent, label, detail, stage)


@contextmanager
def span(start: float, end: float, scope: str = ""):
    progress = _current.get()
    if progress is None:
        yield None
        return
    with progress.span(start, end, scope) as inner:
        yield inner
