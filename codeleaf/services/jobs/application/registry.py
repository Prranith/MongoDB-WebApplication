"""The handler registry: job kinds are added by registration (open/closed)."""

from __future__ import annotations

import re
import threading

from codeleaf.contracts.jobs import JobHandler

_KIND = re.compile(r"^[a-z][a-z0-9_.-]{0,63}$")


class HandlerRegistry:
    """Implements ``contracts.jobs.JobHandlerRegistry``.

    Kinds are dotted lower-case names owned by one service (``exam.grade``).
    Registering a kind twice is a wiring bug and fails start-up.
    """

    def __init__(self) -> None:
        self._handlers: dict[str, JobHandler] = {}
        self._lock = threading.Lock()

    def register(self, kind: str, handler: JobHandler) -> None:
        if not _KIND.match(kind or ""):
            raise ValueError(f"Invalid job kind {kind!r}: use dotted lower-case names such as 'exam.grade'")
        if not callable(handler):
            raise TypeError(f"Handler for {kind!r} is not callable")
        with self._lock:
            if kind in self._handlers:
                raise ValueError(f"A handler for job kind {kind!r} is already registered")
            self._handlers[kind] = handler

    def get(self, kind: str) -> JobHandler | None:
        with self._lock:
            return self._handlers.get(kind)

    def has(self, kind: str) -> bool:
        return self.get(kind) is not None

    def kinds(self) -> list[str]:
        with self._lock:
            return sorted(self._handlers)
