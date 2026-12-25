"""``BatchBudget.run_resumable``: the resume-after-timeout Template shared by the Java engines."""

from __future__ import annotations

from codeleaf.contracts.execution import CaseResult, CaseStatus
from codeleaf.services.execution.domain.budget import BatchBudget, BatchStep


class FakeTime:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def ok(index: int) -> CaseResult:
    return CaseResult(status=CaseStatus.OK, stdout=str(index), engine="e")


def test_everything_done_in_one_step() -> None:
    calls: list[list[int]] = []

    def step(pending: list[int]) -> BatchStep:
        calls.append(list(pending))
        return BatchStep(cases={i: ok(i) for i in pending})

    out = BatchBudget(10, now=FakeTime()).run_resumable(3, step, engine="e")

    assert [r.stdout for r in out] == ["0", "1", "2"] and calls == [[0, 1, 2]]


def test_a_step_that_stops_midway_resumes_with_the_rest() -> None:
    calls: list[list[int]] = []

    def step(pending: list[int]) -> BatchStep:
        calls.append(list(pending))
        if len(calls) == 1:
            timed_out = CaseResult(status=CaseStatus.TIMEOUT, engine="e")
            return BatchStep(cases={0: ok(0), 1: timed_out}, remaining=(2, 3))
        return BatchStep(cases={i: ok(i) for i in pending})

    out = BatchBudget(10, now=FakeTime()).run_resumable(4, step, engine="e")

    assert calls == [[0, 1, 2, 3], [2, 3]]
    assert [r.status for r in out] == [CaseStatus.OK, CaseStatus.TIMEOUT, CaseStatus.OK, CaseStatus.OK]


def test_an_exhausted_budget_marks_the_rest_not_run() -> None:
    clock = FakeTime()

    def step(pending: list[int]) -> BatchStep:
        clock.now += 5  # the first attempt uses up the budget
        return BatchStep(cases={pending[0]: ok(pending[0])}, remaining=tuple(pending[1:]))

    out = BatchBudget(2, now=clock).run_resumable(3, step, engine="e")

    assert [r.status for r in out] == [CaseStatus.OK, CaseStatus.NOT_RUN, CaseStatus.NOT_RUN]
    assert all(r.engine == "e" for r in out)


def test_a_compile_error_answers_every_input() -> None:
    out = BatchBudget(10, now=FakeTime()).run_resumable(
        3, lambda pending: BatchStep(compile_error="Main.java:1: error"), engine="e")

    assert [r.status for r in out] == [CaseStatus.COMPILE_ERROR] * 3
    assert all("Main.java:1: error" in r.stderr for r in out)


def test_inputs_a_step_never_reports_are_not_run() -> None:
    out = BatchBudget(10, now=FakeTime()).run_resumable(2, lambda pending: BatchStep(cases={0: ok(0)}),
                                                        engine="e")
    assert [r.status for r in out] == [CaseStatus.OK, CaseStatus.NOT_RUN]


def test_zero_inputs_never_call_the_step() -> None:
    def step(pending: list[int]) -> BatchStep:
        raise AssertionError("not expected")

    assert BatchBudget(10, now=FakeTime()).run_resumable(0, step, engine="e") == []
