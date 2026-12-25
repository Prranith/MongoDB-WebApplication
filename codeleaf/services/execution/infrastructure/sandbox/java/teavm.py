"""Java via javac + TeaVM (WebAssembly GC) inside SpiderMonkey, in a child process.

Used when no JDK is bundled (or ``CODELEAF_JAVA_ENGINE=teavm``). Each batch
runs in a short-lived child (``teavm_worker.py``) that receives no secrets in
its environment; the parent kills it when a case exceeds its time limit and
continues the remaining cases in a fresh child.
"""

from __future__ import annotations

import json
import os
import queue
import re
import subprocess
import sys
import threading
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from codeleaf.common import progress
from codeleaf.contracts.execution import CaseResult
from codeleaf.services.execution.domain import results
from codeleaf.services.execution.domain.budget import BatchBudget, BatchStep, case_text
from codeleaf.services.execution.domain.errors import RuntimeUnavailable, UnavailableReason, Unsupported
from codeleaf.services.execution.domain.model import RunLimits
from codeleaf.services.execution.infrastructure.sandbox.java import shims

ENGINE = "teavm"
WORKER = Path(__file__).resolve().with_name("teavm_worker.py")
_TIMEOUT = object()

# javac diagnostics meaning "TeaVM's class library lacks this API", not "the program is wrong".
_LIBRARY_GAP = re.compile(
    r"cannot find symbol|does not exist|cannot access|CodeLeaf|no suitable (?:constructor|method)|"
    r"incompatible types: [\w.<>\[\]]*(?:InputStream|Reader|Writer|PrintStream)|is not public in|"
    r"has private access in java\.")


def format_diagnostics(diagnostics: Sequence[Mapping[str, Any]], files: Mapping[str, str], main_file: str) -> str:
    lines = []
    for item in diagnostics:
        severity = str(item.get("severity") or "error").lower()
        if "warning" in severity and "error" not in severity:
            continue
        name = Path(str(item.get("file") or main_file)).name or main_file
        line, column = int(item.get("line") or 0), int(item.get("column") or 0)
        lines.append(f"{name}:{line or '?'}: error: {str(item.get('message') or '').strip()}")
        source_lines = (files.get(name) or "").splitlines()
        if 0 < line <= len(source_lines):
            lines.append(f"    {source_lines[line - 1]}")
            if column > 0:
                lines.append("    " + " " * (column - 1) + "^")
    count = sum(1 for line in lines if ": error: " in line)
    if count:
        lines.append(f"{count} error{'s' if count != 1 else ''}")
    return "\n".join(lines) or "Java compilation failed."


def case_from_message(message: Mapping[str, Any]) -> CaseResult:
    """One worker result. Raises ``Unsupported`` when TeaVM cannot report it faithfully."""
    if message.get("unsupported"):
        raise Unsupported(f"a Java formatting feature ({message['unsupported']})")
    failure = str(message.get("failure") or "")
    stdout, stderr = str(message.get("stdout") or ""), str(message.get("stderr") or "")
    if failure == "__codeleaf_output_limit__" or message.get("limited"):
        return results.from_run(results.RawRun(stdout, stderr, results.FAILURE_EXIT, truncated=True),
                                engine=ENGINE, timeout=0)
    if failure:
        # Null dereference, bounds and stack depth surface as WebAssembly traps
        # rather than catchable Java exceptions.
        raise Unsupported("the program exceeded the call-stack depth" if "recursion" in failure.lower()
                          else "a Java runtime check the TeaVM runtime cannot report faithfully")
    exit_code = message.get("exitCode")
    if exit_code is None:
        raise Unsupported("a Java runtime check the TeaVM runtime cannot report faithfully")
    return results.from_run(results.RawRun(stdout, stderr, int(exit_code)), engine=ENGINE, timeout=0)


class _Child:
    def __init__(self, request: dict, teavm_dir: Path) -> None:
        self.process = subprocess.Popen([sys.executable, str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, env=_child_env(), cwd=str(teavm_dir))
        self._lines: queue.Queue[dict | None] = queue.Queue()
        threading.Thread(target=self._pump, daemon=True, name="codeleaf-teavm-reader").start()
        try:
            assert self.process.stdin is not None
            self.process.stdin.write(json.dumps(request).encode("utf-8"))
            self.process.stdin.close()
        except OSError:
            pass

    def next(self, timeout: float) -> Any:
        try:
            return self._lines.get(timeout=max(0.05, timeout))
        except queue.Empty:
            return _TIMEOUT

    def kill(self) -> None:
        try:
            self.process.kill()
            self.process.wait(timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            pass

    def _pump(self) -> None:
        assert self.process.stdout is not None
        try:
            for raw in self.process.stdout:
                try:
                    self._lines.put(json.loads(raw.decode("utf-8")))
                except ValueError:
                    continue
        finally:
            self._lines.put(None)


def _child_env() -> dict[str, str]:
    env = {"PYTHONPATH": os.pathsep.join(p for p in sys.path if p), "PYTHONIOENCODING": "utf-8",
           "PYTHONDONTWRITEBYTECODE": "1", "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "PATH": os.environ.get("PATH", "")}
    for name in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "LD_LIBRARY_PATH"):
        if os.environ.get(name):
            env[name] = os.environ[name]
    return env


class TeaVMEngine:
    """``JavaEngine`` strategy backed by the TeaVM worker."""

    name = ENGINE

    def __init__(self, teavm_dir: Path, slots: threading.BoundedSemaphore) -> None:
        self._dir = teavm_dir
        self._slots = slots

    def available(self) -> bool:
        return (self._dir / "compiler.wasm").is_file()

    def ready(self) -> bool:
        return self.available()

    def prepare(self, limits: RunLimits) -> None:
        return None  # each batch starts its own child

    def run(self, source: str, stdins: Sequence[str], *, main_file: str, entry_class: str, limits: RunLimits,
            budget: BatchBudget, trusted: bool = False) -> list[CaseResult]:
        if not self.available():
            raise RuntimeUnavailable(UnavailableReason.MISSING_ASSET, "the TeaVM Java runtime is not bundled")
        prepared = shims.prepare(source, entry_class)
        with self._slots:
            return budget.run_resumable(len(stdins), lambda pending: self._batch(prepared, stdins, pending, limits),
                                        engine=ENGINE)

    def _batch(self, prepared: shims.PreparedJava, stdins: Sequence[str], pending: list[int],
               limits: RunLimits) -> BatchStep:
        """Run ``pending`` in one child: the cases it finished, the ones left, or compile diagnostics."""
        request = {"teavmDir": str(self._dir), "files": prepared.files, "launcher": shims.LAUNCHER,
                   "stdins": [stdins[i] for i in pending], "outputLimit": limits.output_limit,
                   "exitMarker": shims.EXIT_MARKER, "unsupportedMarker": shims.UNSUPPORTED_MARKER}
        progress.report(0.08, "Starting the Java compiler", "javac + TeaVM (WebAssembly)", "prepare")
        child = _Child(request, self._dir)
        cases: dict[int, CaseResult] = {}
        try:
            diagnostics = self._await_compiled(child, prepared, limits)
            if diagnostics is not None:
                return BatchStep(compile_error=diagnostics)
            progress.report(0.5, "Compiled to WebAssembly", f"{len(pending)} test case(s) to run", "load")
            for index in pending:
                progress.report(0.52 + 0.43 * index / len(stdins), f"Running {case_text(index, len(stdins))}",
                                f"java {shims.LAUNCHER}", "run")
                message = child.next(limits.run_timeout + 1.0)
                if message is None:
                    raise RuntimeUnavailable(UnavailableReason.CRASHED, "the Java runtime exited unexpectedly")
                if message is _TIMEOUT:
                    cases[index] = results.timed_out(engine=ENGINE, timeout=limits.run_timeout)
                    break  # the rest continue in a fresh child
                cases[index] = case_from_message(message)
            return BatchStep(cases=cases, remaining=tuple(index for index in pending if index not in cases))
        finally:
            child.kill()

    @staticmethod
    def _await_compiled(child: _Child, prepared: shims.PreparedJava, limits: RunLimits) -> str | None:
        """Wait for the child's compile reply: ``None`` once compiled, diagnostics on a compile error;
        anything else is raised as the typed refusal."""
        message = child.next(limits.compile_timeout)
        while isinstance(message, dict) and message.get("type") == "stage":
            progress.report(0.25, f"Compiling {prepared.main_file}", "javac, then TeaVM code generation", "compile")
            message = child.next(limits.compile_timeout)
        if message is _TIMEOUT:
            raise RuntimeUnavailable(UnavailableReason.CRASHED, "the Java compiler did not start in time")
        if message is None:
            raise RuntimeUnavailable(UnavailableReason.CRASHED, "the Java runtime exited unexpectedly")
        kind = message.get("type")
        if kind == "unavailable":
            raise RuntimeUnavailable(UnavailableReason.MISSING_DEPENDENCY, str(message.get("reason") or "")[:200])
        if kind == "unsupported":
            raise Unsupported(str(message.get("reason") or "a feature the TeaVM runtime lacks"))
        if kind == "compile_error":
            diagnostics = message.get("diagnostics") or []
            text = format_diagnostics(diagnostics, prepared.files, prepared.main_file)
            if "CodeLeaf" in text or any(_LIBRARY_GAP.search(str(d.get("message") or "")) for d in diagnostics):
                raise Unsupported("a Java API that the TeaVM runtime does not provide")
            return text
        if kind != "compiled":
            raise RuntimeUnavailable(UnavailableReason.CRASHED, "the Java runtime returned an unexpected response")
        return None
