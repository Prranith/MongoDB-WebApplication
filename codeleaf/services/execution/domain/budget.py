"""The per-request time budget shared by every runner.

A serverless request has a hard wall-clock limit, so a batch of test cases
gets a budget: once it is spent no further case is started and the rest are
reported as ``NOT_RUN``. One helper, used by every runtime.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field

from codeleaf.contracts.execution import CaseResult
from codeleaf.services.execution.domain import results


@dataclass(frozen=True)
class BatchStep:
    """What one resumable batch attempt produced.

    ``cases`` are keyed by absolute stdin index; ``remaining`` are the indices
    still to run (in a fresh attempt); ``compile_error`` ends the whole batch.
    """

    cases: Mapping[int, CaseResult] = field(default_factory=dict)
    remaining: tuple[int, ...] = ()
    compile_error: str | None = None


class BatchBudget:
    def __init__(self, seconds: float, *, now: Callable[[], float] = time.monotonic) -> None:
        self._now = now
        self._deadline = now() + max(0.0, seconds)

    def exhausted(self) -> bool:
        return self._now() >= self._deadline

    def remaining(self) -> float:
        return max(0.0, self._deadline - self._now())

    def run_cases(self, stdins: Sequence[str], run_one: Callable[[int, str], CaseResult], *,
                  engine: str) -> list[CaseResult]:
        """Run each input in order; inputs reached after the deadline are ``NOT_RUN``."""
        out: list[CaseResult] = []
        for index, stdin in enumerate(stdins):
            if self.exhausted():
                out.append(results.not_run(engine=engine))
                continue
            out.append(run_one(index, stdin))
        return out

    def run_resumable(self, total: int, step: Callable[[list[int]], BatchStep], *,
                      engine: str) -> list[CaseResult]:
        """Template Method for engines that run many inputs per attempt and resume
        the rest in a fresh attempt (a timed-out case kills its process).

        ``step`` runs the pending indices once; the budget decides when to stop
        and every input never reached is ``NOT_RUN``.
        """
        slots: list[CaseResult | None] = [None] * total
        pending = list(range(total))
        while pending:
            if self.exhausted():
                self.fill_not_run(slots, pending, engine=engine)
                break
            outcome = step(pending)
            if outcome.compile_error is not None:
                return [results.compile_error(outcome.compile_error, engine=engine) for _ in range(total)]
            for index, case in outcome.cases.items():
                slots[index] = case
            pending = list(outcome.remaining)
        return [case or results.not_run(engine=engine) for case in slots]

    def fill_not_run(self, slots: list[CaseResult | None], indices: Sequence[int], *, engine: str) -> None:
        for index in indices:
            slots[index] = results.not_run(engine=engine)


def case_text(index: int, total: int) -> str:
    return "the program" if total == 1 else f"test case {index + 1}/{total}"
