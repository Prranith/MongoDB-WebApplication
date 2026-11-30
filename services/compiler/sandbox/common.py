"""Result types shared by the in-function language runners."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Optional

ENGINE = "codeleaf-vercel"


def env_float(name: str, default: float) -> float:
    try:
        return max(0.5, float(os.getenv(name, default)))
    except (TypeError, ValueError):
        return default


def run_timeout() -> float:
    """Per-test-case wall time for one program run inside the sandbox."""
    return env_float("CODE_EXECUTION_TIMEOUT_SECONDS", 10.0)


def batch_deadline() -> float:
    """Monotonic time after which no further test case is started.

    Vercel stops a request after 60 s; the built-in runtime keeps well inside
    that so the Piston/Paiza fallback still has time when it is needed.
    """
    import time

    return time.monotonic() + env_float("CODE_BATCH_BUDGET_SECONDS", 35.0)


def budget_exhausted_result() -> dict:
    return make_result("", "Not run: this request's execution time budget was used up by earlier test cases.", 124)


def case_text(index: int, total: int) -> str:
    return "the program" if total == 1 else f"test case {index + 1}/{total}"


def report(percent: float, label: str, detail: str = "", stage: str = "") -> None:
    from services.compiler import progress

    progress.report(percent, label, detail, stage)


def output_limit() -> int:
    try:
        return max(4096, int(os.getenv("CODE_EXECUTION_OUTPUT_LIMIT_BYTES", str(1 << 20))))
    except ValueError:
        return 1 << 20


def make_result(stdout: str = "", stderr: str = "", code: int = 0, engine: str = ENGINE) -> dict:
    stdout = str(stdout or "")
    stderr = str(stderr or "")
    return {
        "stdout": stdout,
        "stderr": stderr,
        "code": int(code or 0),
        "output": stdout if stdout else stderr,
        "engine": engine,
    }


def decode(data: bytes) -> str:
    return (data or b"").decode("utf-8", "replace")


def limit_notes(timed_out: bool, truncated: bool, trap: str, timeout: float) -> str:
    notes = []
    if timed_out:
        notes.append(f"Time limit exceeded: the program ran longer than {timeout:g} seconds.")
    if truncated:
        notes.append("Output limit exceeded: the program output was truncated.")
    if trap:
        notes.append(f"Runtime error: {trap}.")
    return "\n".join(notes)


def join_err(stderr: str, note: str) -> str:
    if not note:
        return stderr
    if stderr and not stderr.endswith("\n"):
        stderr += "\n"
    return stderr + note


@dataclass
class SandboxOutcome:
    """What the in-function runtime produced for a batch of inputs.

    ``fallback_reason`` is set when the runtime could not faithfully run the
    program (an unavailable module, header or Java class-library API). The
    caller then retries the whole batch on the external providers. Genuine
    program errors (syntax errors, exceptions, wrong output, time limits)
    never set it.
    """

    results: list = field(default_factory=list)
    fallback_reason: Optional[str] = None
