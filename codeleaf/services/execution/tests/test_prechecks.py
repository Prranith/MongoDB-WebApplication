"""Pre-execution source checks (Strategy per language) and how the executor applies them."""

from __future__ import annotations

from contextlib import contextmanager

from codeleaf.contracts.execution import CaseStatus, ExecutionRequest, Language
from codeleaf.services.execution.application.executor import ExecutionPolicy, SandboxExecutor
from codeleaf.services.execution.application.prechecks import DEFAULT_PRECHECKS, JavaFilenamePrecheck
from codeleaf.services.execution.application.registry import RunnerRegistry
from codeleaf.services.execution.application.warmup import Warmup
from codeleaf.services.execution.tests.fakes import FakeRunner

MISMATCHED = "public class Solution { public static void main(String[] a) {} }"


class CountingAdmission:
    def __init__(self) -> None:
        self.taken = 0

    @contextmanager
    def slot(self, timeout: float):
        self.taken += 1
        yield True


def build(runner: FakeRunner, **kwargs) -> tuple[SandboxExecutor, CountingAdmission]:
    registry = RunnerRegistry()
    registry.register(runner)
    admission = CountingAdmission()
    return SandboxExecutor(registry, admission=admission, warmup=Warmup(registry), policy=ExecutionPolicy(),
                           **kwargs), admission


def test_java_filename_precheck_reports_a_mismatched_public_class() -> None:
    request = ExecutionRequest(Language.JAVA, MISMATCHED, ("",), filename="Main.java", enforce_filename=True)
    problem = JavaFilenamePrecheck().check(request)
    assert problem is not None and "Solution.java" in problem


def test_java_filename_precheck_is_silent_unless_enforced() -> None:
    request = ExecutionRequest(Language.JAVA, MISMATCHED, ("",), filename="Main.java", enforce_filename=False)
    assert JavaFilenamePrecheck().check(request) is None


def test_default_prechecks_cover_java_only() -> None:
    assert set(DEFAULT_PRECHECKS) == {Language.JAVA}
    assert isinstance(DEFAULT_PRECHECKS[Language.JAVA], JavaFilenamePrecheck)


def test_executor_without_prechecks_runs_a_mismatched_java_file() -> None:
    runner = FakeRunner(Language.JAVA, engine="openjdk")
    executor, admission = build(runner, prechecks={})

    out = executor.execute(ExecutionRequest(Language.JAVA, MISMATCHED, ("",), filename="Main.java",
                                            enforce_filename=True))

    assert out[0].status is CaseStatus.OK and len(runner.jobs) == 1 and admission.taken == 1


def test_a_custom_precheck_rejects_every_input_before_admission() -> None:
    class NoGotos:
        def check(self, request: ExecutionRequest) -> str | None:
            return "goto is not allowed" if "goto" in request.source else None

    runner = FakeRunner(Language.C, engine="clang")
    executor, admission = build(runner, prechecks={Language.C: NoGotos()})

    out = executor.execute(ExecutionRequest(Language.C, "int main(){ goto x; }", ("1", "2", "3")))

    assert [r.status for r in out] == [CaseStatus.COMPILE_ERROR] * 3
    assert all(r.stderr == "goto is not allowed" and r.engine == "clang" for r in out)
    assert runner.jobs == [] and admission.taken == 0


def test_a_passing_precheck_lets_the_program_run() -> None:
    class Never:
        def check(self, request: ExecutionRequest) -> str | None:
            return None

    runner = FakeRunner(Language.PYTHON)
    executor, admission = build(runner, prechecks={Language.PYTHON: Never()})
    assert executor.execute(ExecutionRequest(Language.PYTHON, "print(1)", ("a",)))[0].stdout == "A"
    assert admission.taken == 1
