"""``TrustedJavaRunner`` port for the sandbox health probe (Adapter).

The health probe needs exactly two things: run one constant, server-owned
Java program on OpenJDK without the bytecode verifier, and report how the
JVM is isolated. This adapter exposes only those, so ``HealthService`` never
holds the whole runtime composition root.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Protocol

from codeleaf.contracts.execution import CaseResult
from codeleaf.services.execution.domain.budget import BatchBudget


class _TrustedRunner(Protocol):
    def run_trusted(self, source: str, *, budget: BatchBudget) -> CaseResult | None: ...


class _IsolationReporter(Protocol):
    def isolation_mode(self) -> str: ...


class TrustedJavaProbe:
    """Implements :class:`codeleaf.services.execution.application.ports.TrustedJavaRunner`."""

    def __init__(self, java: _TrustedRunner, pool: _IsolationReporter, *, budget_seconds: float,
                 monotonic: Callable[[], float] = time.monotonic) -> None:
        self._java = java
        self._pool = pool
        self._budget_seconds = budget_seconds
        self._now = monotonic

    def run_trusted_java(self, source: str) -> CaseResult | None:
        budget = BatchBudget(self._budget_seconds, now=self._now)
        return self._java.run_trusted(source, budget=budget)

    def isolation_mode(self) -> str:
        return self._pool.isolation_mode()
