from __future__ import annotations

import threading

import pytest

from codeleaf.common.events import RecordingEventBus
from codeleaf.contracts.events import CodeExecuted
from codeleaf.contracts.execution import CaseResult, CaseStatus, ExecutionRequest, Language
from codeleaf.services.execution.application.admission import AdmissionControl
from codeleaf.services.execution.application.executor import ExecutionPolicy, SandboxExecutor
from codeleaf.services.execution.application.registry import RunnerRegistry
from codeleaf.services.execution.application.warmup import Warmup
from codeleaf.services.execution.domain.errors import Restricted, RuntimeUnavailable, UnavailableReason, Unsupported
from codeleaf.services.execution.domain.model import PrewarmPolicy
from codeleaf.services.execution.tests.fakes import FakeRunner, raising


def build(*runners: FakeRunner, enabled: bool = True, slots: int = 2, budget: float = 35.0,
          prewarm: str = "auto") -> tuple[SandboxExecutor, RecordingEventBus, AdmissionControl]:
    registry = RunnerRegistry()
    for runner in runners:
        registry.register(runner)
    events = RecordingEventBus()
    admission = AdmissionControl(slots)
    executor = SandboxExecutor(registry, admission=admission, warmup=Warmup(registry), events=events,
                               policy=ExecutionPolicy(enabled=enabled, batch_budget_seconds=budget,
                                                      prewarm=PrewarmPolicy.parse(prewarm)))
    return executor, events, admission


def request(language: Language = Language.PYTHON, *stdins: str, **kwargs) -> ExecutionRequest:
    return ExecutionRequest(language=language, source="print(1)", stdins=stdins or ("a",), **kwargs)


# Registry ---------------------------------------------------------------------
def test_registry_dispatches_by_language_and_rejects_duplicates() -> None:
    clang = FakeRunner(Language.C, Language.CPP, engine="clang")
    registry = RunnerRegistry()
    registry.register(clang)
    registry.register(FakeRunner(Language.PYTHON))

    assert registry.get(Language.CPP) is clang
    assert registry.languages() == (Language.PYTHON, Language.C, Language.CPP)
    assert len(registry.runners()) == 2
    with pytest.raises(ValueError):
        registry.register(FakeRunner(Language.C))
    with pytest.raises(Unsupported):
        registry.get(Language.JAVA)
    registry.unregister(Language.C)
    assert not registry.has(Language.C)


# Execution --------------------------------------------------------------------
def test_execute_runs_every_input_and_publishes_an_event() -> None:
    runner = FakeRunner(Language.PYTHON)
    executor, events, _ = build(runner)

    out = executor.execute(request(Language.PYTHON, "a", "b"))

    assert [r.stdout for r in out] == ["A", "B"]
    assert runner.jobs[0].stdins == ("a", "b") and runner.jobs[0].limits.run_timeout == 10.0
    assert events.of_type(CodeExecuted) == [CodeExecuted(language="python", cases=2, ok=True,
                                                         occurred_at=events.published[0].occurred_at)]


def test_execute_without_inputs_does_nothing() -> None:
    executor, events, _ = build(FakeRunner(Language.PYTHON))
    assert executor.execute(ExecutionRequest(Language.PYTHON, "x", stdins=())) == []
    assert events.published == []


def test_probe_runs_can_skip_the_event() -> None:
    executor, events, _ = build(FakeRunner(Language.PYTHON))
    executor.execute(request(), publish=False)
    assert events.published == []


@pytest.mark.parametrize("error, status", [
    (RuntimeUnavailable(UnavailableReason.WARMING_UP), CaseStatus.UNAVAILABLE),
    (Unsupported("threads"), CaseStatus.UNSUPPORTED),
    (Restricted("java.io.File"), CaseStatus.RESTRICTED),
    (RuntimeError("bug"), CaseStatus.UNAVAILABLE),
])
def test_runner_failures_become_one_result_per_input(error: Exception, status: CaseStatus) -> None:
    executor, events, _ = build(FakeRunner(Language.PYTHON, engine="cpython", behaviour=raising(error)))

    out = executor.execute(request(Language.PYTHON, "a", "b", "c"))

    assert [r.status for r in out] == [status] * 3
    assert all(r.engine == "cpython" and r.exit_code == 1 and r.stderr for r in out)
    assert events.of_type(CodeExecuted)[0].ok is False


def test_unknown_language_is_unsupported() -> None:
    executor, _, _ = build(FakeRunner(Language.PYTHON))
    out = executor.execute(request(Language.JAVA))
    assert out[0].status is CaseStatus.UNSUPPORTED and "Java is not available" in out[0].stderr


def test_disabled_execution_is_unavailable() -> None:
    runner = FakeRunner(Language.PYTHON)
    executor, _, _ = build(runner, enabled=False)

    out = executor.execute(request())

    assert out[0].status is CaseStatus.UNAVAILABLE and "turned off" in out[0].stderr
    assert runner.jobs == []
    assert executor.wait_ready([Language.PYTHON], 0.1) == []


def test_short_runner_output_is_padded_with_not_run() -> None:
    executor, _, _ = build(FakeRunner(Language.PYTHON, behaviour=lambda job: [CaseResult(status=CaseStatus.OK)]))
    out = executor.execute(request(Language.PYTHON, "a", "b"))
    assert [r.status for r in out] == [CaseStatus.OK, CaseStatus.NOT_RUN]


def test_java_filename_rule_is_enforced_before_running() -> None:
    runner = FakeRunner(Language.JAVA, engine="openjdk")
    executor, _, _ = build(runner)
    source = "public class Solution { public static void main(String[] a) {} }"

    rejected = executor.execute(ExecutionRequest(Language.JAVA, source, ("",), filename="Main.java",
                                                 enforce_filename=True))
    accepted = executor.execute(ExecutionRequest(Language.JAVA, source, ("",), filename="Main.java"))

    assert rejected[0].status is CaseStatus.COMPILE_ERROR and "Solution.java" in rejected[0].stderr
    assert accepted[0].status is CaseStatus.OK and len(runner.jobs) == 1


def test_admission_refuses_when_every_slot_stays_busy() -> None:
    executor, _, admission = build(FakeRunner(Language.PYTHON), slots=1, budget=0.05)
    with admission.slot(timeout=1) as held:
        assert held
        out = executor.execute(request())
    assert out[0].status is CaseStatus.UNAVAILABLE and "busy" in out[0].stderr


def test_admission_bounds_concurrency() -> None:
    inside = threading.Semaphore(0)
    gate = threading.Event()
    peak = {"now": 0, "max": 0}
    lock = threading.Lock()

    def slow(job):
        with lock:
            peak["now"] += 1
            peak["max"] = max(peak["max"], peak["now"])
        inside.release()
        gate.wait(5)
        with lock:
            peak["now"] -= 1
        return [CaseResult(status=CaseStatus.OK) for _ in job.stdins]

    executor, _, _ = build(FakeRunner(Language.PYTHON, behaviour=slow), slots=2)
    threads = [threading.Thread(target=executor.execute, args=(request(),)) for _ in range(4)]
    for thread in threads:
        thread.start()
    inside.acquire(timeout=5)
    inside.acquire(timeout=5)
    gate.set()
    for thread in threads:
        thread.join(5)
    assert peak["max"] == 2


# Warm-up ------------------------------------------------------------------------
def test_prewarm_is_non_blocking_and_wait_ready_reports_ready_languages() -> None:
    runner = FakeRunner(Language.PYTHON)
    runner.release.clear()
    executor, _, _ = build(runner, FakeRunner(Language.JAVA, warm=False))

    executor.prewarm([Language.PYTHON])  # returns while prepare() is blocked
    assert executor.wait_ready([Language.PYTHON], 0.05) == []
    runner.release.set()

    assert executor.wait_ready([Language.PYTHON], 5) == [Language.PYTHON]
    assert executor.is_ready(Language.PYTHON) and runner.prepare_calls == 1


def test_auto_policy_only_warms_runtimes_that_ask_for_it() -> None:
    eager, lazy = FakeRunner(Language.PYTHON), FakeRunner(Language.C, warm=False)
    executor, _, _ = build(eager, lazy, prewarm="auto")

    executor.prewarm()

    assert eager.prepared.wait(5)
    assert lazy.prepare_calls == 0


def test_explicit_policy_and_none() -> None:
    python, java = FakeRunner(Language.PYTHON, warm=False), FakeRunner(Language.JAVA, warm=False)
    executor, _, _ = build(python, java, prewarm="java")
    executor.prewarm()
    assert java.prepared.wait(5) and python.prepare_calls == 0

    quiet = FakeRunner(Language.PYTHON)
    executor, _, _ = build(quiet, prewarm="none")
    executor.prewarm()
    assert not quiet.prepared.wait(0.1)


def test_the_last_stage_says_how_the_run_ended() -> None:
    from codeleaf.common import progress
    from codeleaf.services.execution.application.executor import _ending

    ok, wrong = CaseResult(CaseStatus.OK), CaseResult(CaseStatus.OK, exit_code=1)
    assert _ending([ok, wrong]) == ("Execution finished", "done")
    assert _ending([CaseResult(CaseStatus.COMPILE_ERROR)] * 2) == ("Compilation failed", "error")
    assert _ending([CaseResult(CaseStatus.UNAVAILABLE)]) == ("Execution could not be completed", "error")

    executor, _, _ = build(FakeRunner(Language.PYTHON))
    events: list[progress.ProgressEvent] = []
    token = progress.activate(progress.ProgressReporter(sink=events.append))
    try:
        executor.execute(request())
    finally:
        progress.deactivate(token)
    assert (events[-1].percent, events[-1].label, events[-1].stage) == (100, "Execution finished", "done")
