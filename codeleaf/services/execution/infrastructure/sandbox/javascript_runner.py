"""JavaScript in an isolated QuickJS context.

The context exposes only ``console``, ``readline()`` and ``prompt()``; there
is no ``process``, ``require``, filesystem or network. Memory, stack, source,
input, output and time are all limited. ``quickjs`` is imported lazily.
"""

from __future__ import annotations

import json
import time
from typing import Any

from codeleaf.common import progress
from codeleaf.contracts.execution import CaseResult, CaseStatus, Language
from codeleaf.services.execution.application.ports import RunJob
from codeleaf.services.execution.domain import results
from codeleaf.services.execution.domain.budget import case_text
from codeleaf.services.execution.domain.errors import InputTooLarge, RuntimeUnavailable, UnavailableReason

MAX_SOURCE_LENGTH = 128 * 1024
MAX_STDIN_LENGTH = 64 * 1024
MAX_OUTPUT_LENGTH = 32 * 1024
MEMORY_LIMIT_BYTES = 32 * 1024 * 1024
STACK_LIMIT_BYTES = 512 * 1024

_SETUP = """
(() => {
  const stdout = [];
  const stderr = [];
  const inputLines = %(input)s;
  let inputIndex = 0;
  let outputLength = 0;
  const maxOutputLength = %(limit)d;
  const format = value => {
    if (typeof value === 'string') return value;
    try {
      const serialized = JSON.stringify(value);
      return serialized === undefined ? String(value) : serialized;
    } catch (_) {
      return String(value);
    }
  };
  const write = (target, values) => {
    if (outputLength >= maxOutputLength) return;
    const line = values.map(format).join(' ');
    const available = maxOutputLength - outputLength;
    const clipped = line.slice(0, available);
    target.push(clipped);
    outputLength += clipped.length + 1;
    if (clipped.length < line.length || outputLength >= maxOutputLength) {
      const notice = '[output truncated]';
      target.push(notice);
      outputLength += notice.length;
    }
  };
  Object.defineProperty(globalThis, 'console', {
    value: Object.freeze({
      log: (...values) => write(stdout, values),
      info: (...values) => write(stdout, values),
      warn: (...values) => write(stderr, values),
      error: (...values) => write(stderr, values)
    })
  });
  Object.defineProperty(globalThis, 'readline', { value: () => inputLines[inputIndex++] || '' });
  Object.defineProperty(globalThis, 'prompt', { value: () => inputLines[inputIndex++] || '' });
  Object.defineProperty(globalThis, '__codeleafOutput', {
    value: () => JSON.stringify({ stdout: stdout.join('\\n'), stderr: stderr.join('\\n') })
  });
})();
"""


def _quickjs() -> Any:
    try:
        import quickjs  # noqa: PLC0415 - optional dependency
    except ImportError as exc:
        raise RuntimeUnavailable(UnavailableReason.MISSING_DEPENDENCY, "quickjs is not installed") from exc
    return quickjs


class JavaScriptRunner:
    languages = (Language.JAVASCRIPT,)
    engine = "quickjs"

    def __init__(self, *, timeout: float) -> None:
        self._timeout = max(0.1, min(10.0, float(timeout)))

    @property
    def timeout(self) -> float:
        return self._timeout

    def ready(self) -> bool:
        try:
            _quickjs()
        except RuntimeUnavailable:
            return False
        return True

    def prepare(self) -> None:
        _quickjs()

    def warm_by_default(self) -> bool:
        return False  # nothing to prepare

    def run(self, job: RunJob) -> list[CaseResult]:
        if len(job.source) > MAX_SOURCE_LENGTH:
            raise InputTooLarge("JavaScript source exceeds the 128 KB limit.")
        progress.report(0.05, "Preparing the JavaScript sandbox", "QuickJS, isolated from the server", "prepare")
        quickjs = _quickjs()
        total = len(job.stdins)

        def run_one(index: int, stdin: str) -> CaseResult:
            progress.report(0.25 + 0.7 * index / total, f"Running {case_text(index, total)}", "main.js in QuickJS",
                            "run")
            if len(stdin) > MAX_STDIN_LENGTH:
                return CaseResult(status=CaseStatus.UNSUPPORTED, exit_code=results.FAILURE_EXIT, engine=self.engine,
                                  stderr="JavaScript standard input exceeds the 64 KB limit.")
            return self._run_case(quickjs, job.source, stdin)

        return job.budget.run_cases(job.stdins, run_one, engine=self.engine)

    def _run_case(self, quickjs: Any, source: str, stdin: str) -> CaseResult:
        context = quickjs.Context()
        context.set_memory_limit(MEMORY_LIMIT_BYTES)
        context.set_max_stack_size(STACK_LIMIT_BYTES)
        context.eval(_SETUP % {"input": json.dumps(stdin.splitlines(), ensure_ascii=True),
                               "limit": MAX_OUTPUT_LENGTH})
        context.set_time_limit(self._timeout)
        started = time.monotonic()
        error = ""
        timed_out = False
        try:
            context.eval(source)
        except quickjs.JSException as exc:
            message = str(exc)
            # QuickJS stops a script over its time limit with "InternalError: interrupted".
            timed_out = "interrupted" in message.lower()
            error = message
        elapsed = int((time.monotonic() - started) * 1000)
        context.set_time_limit(-1)
        try:
            output = json.loads(context.eval("__codeleafOutput()"))
        except (quickjs.JSException, ValueError):
            output = {"stdout": "", "stderr": ""}
        stdout = str(output.get("stdout") or "")
        stderr = str(output.get("stderr") or "")
        if timed_out:
            return results.timed_out(engine=self.engine, timeout=self._timeout, stdout=stdout, stderr=stderr,
                                     duration_ms=elapsed)
        if error:
            return CaseResult(status=CaseStatus.RUNTIME_ERROR, stdout=stdout, stderr=results.join_err(stderr, error),
                              exit_code=results.FAILURE_EXIT, duration_ms=elapsed, engine=self.engine)
        return CaseResult(status=CaseStatus.OK, stdout=stdout, stderr=stderr, exit_code=0, duration_ms=elapsed,
                          engine=self.engine)
