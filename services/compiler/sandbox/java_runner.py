"""Parent side of the in-function Java runtime.

Each batch is compiled and run in a short-lived child process
(``java_worker.py``). The child receives no secrets in its environment, and
the parent kills it when a test case exceeds its time limit; remaining
cases are then retried in a fresh child so one infinite loop cannot block
the others.
"""

from __future__ import annotations

import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import java_source
from .common import SandboxOutcome, case_text, env_float, join_err, make_result, output_limit, report, run_timeout
from .wasi import RUNTIME_DIR, SandboxUnavailable

TEAVM_DIR = RUNTIME_DIR / "teavm"
WORKER = Path(__file__).with_name("java_worker.py")
_slots = threading.BoundedSemaphore(max(1, int(os.getenv("CODELEAF_JAVA_CONCURRENCY", "3"))))

# javac diagnostics that mean "TeaVM's class library or the compatibility
# layer lacks this API" rather than "the submitted program is wrong". The
# external JVM gives the authoritative answer for these.
_LIBRARY_GAP = re.compile(
    r"cannot find symbol|does not exist|cannot access|CodeLeaf|no suitable (?:constructor|method)|"
    r"incompatible types: [\w.<>\[\]]*(?:InputStream|Reader|Writer|PrintStream)|is not public in|has private access in java\.",
)


def available() -> bool:
    return (TEAVM_DIR / "compiler.wasm").is_file()


def _child_env() -> dict:
    env = {
        "PYTHONPATH": os.pathsep.join(p for p in sys.path if p),
        "PYTHONIOENCODING": "utf-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PATH": os.environ.get("PATH", ""),
    }
    for name in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "LD_LIBRARY_PATH"):
        if os.environ.get(name):
            env[name] = os.environ[name]
    return env


def _format_diagnostics(diagnostics: list, files: dict, main_file: str) -> str:
    lines = []
    for item in diagnostics:
        message = str(item.get("message") or "").strip()
        severity = str(item.get("severity") or "error").lower()
        if "warning" in severity and "error" not in severity:
            continue
        name = Path(str(item.get("file") or main_file)).name or main_file
        line = int(item.get("line") or 0)
        column = int(item.get("column") or 0)
        lines.append(f"{name}:{line or '?'}: error: {message}")
        source = files.get(name)
        if source and line > 0:
            source_lines = source.splitlines()
            if line <= len(source_lines):
                text = source_lines[line - 1]
                lines.append(f"    {text}")
                if column > 0:
                    lines.append("    " + " " * (column - 1) + "^")
    count = sum(1 for line in lines if ": error: " in line)
    if count:
        lines.append(f"{count} error{'s' if count != 1 else ''}")
    return "\n".join(lines) or "Java compilation failed."


class _Child:
    def __init__(self, request: dict):
        self.process = subprocess.Popen(
            [sys.executable, str(WORKER)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=_child_env(),
            cwd=str(TEAVM_DIR),
        )
        self.lines: "queue.Queue[dict | None]" = queue.Queue()
        threading.Thread(target=self._pump, daemon=True).start()
        try:
            self.process.stdin.write(json.dumps(request).encode("utf-8"))
            self.process.stdin.close()
        except OSError:
            pass

    def _pump(self):
        try:
            for raw in self.process.stdout:
                try:
                    self.lines.put(json.loads(raw.decode("utf-8")))
                except ValueError:
                    continue
        finally:
            self.lines.put(None)

    def next(self, timeout: float):
        try:
            return self.lines.get(timeout=max(0.05, timeout))
        except queue.Empty:
            return "timeout"

    def kill(self):
        try:
            self.process.kill()
        except OSError:
            pass
        try:
            self.process.wait(timeout=5)
        except Exception:
            pass


def run(code: str, stdins: list[str], entry_class: str) -> SandboxOutcome:
    """Real JDK first (full Java semantics); TeaVM only when no JDK is bundled."""
    from . import java_native

    if java_native.available() and os.getenv("CODELEAF_JAVA_ENGINE", "auto") != "teavm":
        file_name = f"{java_source._public_type(str(code or '')) or entry_class or 'Main'}.java"
        try:
            return java_native.run(code, stdins, file_name)
        except SandboxUnavailable as exc:
            report(8, "Real JDK unavailable on this instance — using the WebAssembly Java runtime", str(exc), "prepare")
    return _run_teavm(code, stdins, entry_class)


def _run_teavm(code: str, stdins: list[str], entry_class: str) -> SandboxOutcome:
    if not available():
        raise SandboxUnavailable("Java runtime assets are missing")
    prepared = java_source.prepare(code, entry_class)
    if prepared.fallback_reason:
        return SandboxOutcome(fallback_reason=prepared.fallback_reason)

    timeout = run_timeout()
    startup_budget = env_float("CODE_COMPILE_TIMEOUT_SECONDS", 25.0)
    batch_deadline = time.monotonic() + env_float("CODE_BATCH_BUDGET_SECONDS", 35.0)
    results: list = [None] * len(stdins)
    pending = list(range(len(stdins)))

    with _slots:
        while pending:
            if time.monotonic() >= batch_deadline:
                for index in pending:
                    results[index] = make_result("", f"Time limit exceeded: the program ran longer than {timeout:g} seconds.", 124)
                break
            request = {
                "teavmDir": str(TEAVM_DIR),
                "files": prepared.files,
                "launcher": java_source.LAUNCHER,
                "stdins": [stdins[i] for i in pending],
                "outputLimit": output_limit(),
                "exitMarker": java_source.EXIT_MARKER,
                "unsupportedMarker": java_source.UNSUPPORTED_MARKER,
            }
            report(8, "Starting the Java compiler", "javac + TeaVM (WebAssembly)", "prepare")
            child = _Child(request)
            try:
                message = child.next(startup_budget)
                while isinstance(message, dict) and message.get("type") == "stage":
                    report(25, f"Compiling {prepared.main_file}", "javac, then TeaVM code generation", "compile")
                    message = child.next(startup_budget)
                if message == "timeout":
                    raise SandboxUnavailable("Java compiler did not start in time")
                if message is None:
                    raise SandboxUnavailable("Java runtime exited unexpectedly")
                kind = message.get("type")
                if kind == "unavailable":
                    raise SandboxUnavailable(message.get("reason") or "Java runtime unavailable")
                if kind == "fallback":
                    return SandboxOutcome(fallback_reason=message.get("reason"))
                if kind == "compile_error":
                    diagnostics = message.get("diagnostics") or []
                    text = _format_diagnostics(diagnostics, prepared.files, prepared.main_file)
                    if any(_LIBRARY_GAP.search(str(d.get("message") or "")) for d in diagnostics) or "CodeLeaf" in text:
                        return SandboxOutcome(fallback_reason="the program uses a Java API that the built-in runtime does not provide")
                    return SandboxOutcome(results=[make_result("", text, 1) for _ in stdins])
                if kind != "compiled":
                    raise SandboxUnavailable("Java runtime returned an unexpected response")

                report(50, "Compiled to WebAssembly", f"{len(stdins)} test case{'s' if len(stdins) != 1 else ''} to run", "load")
                batch = list(pending)
                for position, index in enumerate(batch):
                    report(52 + 43 * index / len(stdins), f"Running {case_text(index, len(stdins))}", f"java {java_source.LAUNCHER}", "run")
                    message = child.next(timeout + 1.0)
                    if message == "timeout" or message is None:
                        child.kill()
                        if message is None:
                            raise SandboxUnavailable("Java runtime exited unexpectedly")
                        results[index] = make_result("", f"Time limit exceeded: the program ran longer than {timeout:g} seconds.", 124)
                        pending = batch[position + 1:]
                        break
                    outcome = _case_result(message, timeout)
                    if outcome is None:
                        return SandboxOutcome(fallback_reason=_fallback_text(message))
                    results[index] = outcome
                else:
                    pending = []
            finally:
                child.kill()
    return SandboxOutcome(results=results)


def _fallback_text(message: dict) -> str:
    if message.get("unsupported"):
        return f"the program uses a Java formatting feature the built-in runtime does not support ({message['unsupported']})"
    failure = str(message.get("failure") or "")
    if "recursion" in failure.lower():
        return "the program exceeded the built-in runtime's call-stack depth"
    return "the program hit a Java runtime check the built-in runtime cannot report faithfully"


def _case_result(message: dict, timeout: float):
    """Turn one worker result into a run result, or None to request a fallback."""
    if message.get("unsupported"):
        return None
    failure = message.get("failure")
    stdout = str(message.get("stdout") or "")
    stderr = str(message.get("stderr") or "")
    if failure == "__codeleaf_output_limit__" or message.get("limited"):
        return make_result(stdout, join_err(stderr, "Output limit exceeded: the program output was truncated."), 1)
    if failure:
        # Null dereference, array bounds, division by zero and stack depth
        # surface as WebAssembly traps instead of catchable Java exceptions.
        return None
    exit_code = message.get("exitCode")
    if exit_code is None:
        return None
    return make_result(stdout, stderr, int(exit_code))
