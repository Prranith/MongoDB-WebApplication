"""Prepares the runtimes a live exam needs, on every server that serves it."""

from __future__ import annotations

import threading
from collections.abc import Callable

from codeleaf.contracts.execution import CodeExecutor, Language
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus


class LiveExamWarmup:
    """Asks the executor for the paper's languages the first time this server sees the exam live.

    A server prepares nothing at start, and a warm-up reaches only the server that gets it. The students'
    own polls reach every server that serves the exam, one started by hand or in the middle of it included,
    so each has its runtimes before the first run lands there. Once per language and server; never waits.
    """

    def __init__(self, executor: Callable[[], CodeExecutor | None]) -> None:
        self._executor = executor
        self._asked: set[Language] = set()
        self._lock = threading.Lock()

    def ensure(self, exam: Exam) -> None:
        if exam.status is not ExamStatus.LIVE:
            return
        with self._lock:
            missing = [language for language in exam.paper.languages if language not in self._asked]
            self._asked.update(missing)
        executor = self._executor() if missing else None
        if executor is not None:
            executor.prewarm(missing)
