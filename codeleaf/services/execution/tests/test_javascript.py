"""JavaScript runs for real (QuickJS is a normal dependency)."""

from __future__ import annotations

import pytest

from codeleaf.contracts.execution import CaseStatus, Language
from codeleaf.services.execution.application.ports import RunJob
from codeleaf.services.execution.domain.budget import BatchBudget
from codeleaf.services.execution.domain.errors import InputTooLarge
from codeleaf.services.execution.domain.model import RunLimits
from codeleaf.services.execution.infrastructure.sandbox.javascript_runner import JavaScriptRunner

pytest.importorskip("quickjs")


def run(source: str, *stdins: str, timeout: float = 3.0):
    job = RunJob(language=Language.JAVASCRIPT, source=source, stdins=stdins or ("",), filename="",
                 limits=RunLimits(), budget=BatchBudget(30))
    return JavaScriptRunner(timeout=timeout).run(job)


def test_console_and_readline() -> None:
    out = run("const n = Number(readline()); console.log('sum', n + Number(prompt())); console.error({a: 1})",
              "2\n3")
    assert out[0].status is CaseStatus.OK and out[0].ok
    assert out[0].stdout == "sum 5" and out[0].stderr == '{"a":1}' and out[0].engine == "quickjs"


def test_each_input_gets_a_fresh_context() -> None:
    out = run("globalThis.count = (globalThis.count || 0) + 1; console.log(count, readline())", "a", "b")
    assert [r.stdout for r in out] == ["1 a", "1 b"]


def test_uncaught_exception_is_a_runtime_error() -> None:
    out = run("console.log('before'); throw new TypeError('boom')")
    assert out[0].status is CaseStatus.RUNTIME_ERROR and out[0].exit_code == 1
    assert out[0].stdout == "before" and "TypeError: boom" in out[0].stderr


def test_infinite_loop_times_out_with_exit_124() -> None:
    out = run("while (true) {}", timeout=0.2)
    assert out[0].status is CaseStatus.TIMEOUT and out[0].exit_code == 124
    assert "longer than 0.2 seconds" in out[0].stderr


def test_node_apis_are_absent() -> None:
    out = run("console.log(typeof process, typeof require)")
    assert out[0].stdout == "undefined undefined"


def test_memory_limit_stops_allocation() -> None:
    out = run("const a = []; while (true) a.push(new Array(100000).fill(1));")
    assert out[0].status is CaseStatus.RUNTIME_ERROR


def test_output_is_capped() -> None:
    out = run("for (let i = 0; i < 100000; i++) console.log('xxxxxxxxxx')")
    assert len(out[0].stdout) < 40 * 1024 and out[0].stdout.endswith("[output truncated]")


def test_source_and_stdin_limits() -> None:
    with pytest.raises(InputTooLarge):
        run("//" + "x" * (128 * 1024))
    out = run("console.log(1)", "x" * (64 * 1024 + 1), "ok")
    assert out[0].status is CaseStatus.UNSUPPORTED and "64 KB" in out[0].stderr
    assert out[1].status is CaseStatus.OK


def test_timeout_is_clamped() -> None:
    assert JavaScriptRunner(timeout=99).timeout == 10.0
    assert JavaScriptRunner(timeout=0).timeout == 0.1
