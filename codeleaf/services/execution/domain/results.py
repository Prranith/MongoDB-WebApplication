"""Building :class:`CaseResult` values: the one result type every runner returns."""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.contracts.execution import CaseResult, CaseStatus
from codeleaf.services.execution.domain.errors import SandboxError

TIMEOUT_EXIT = 124
TRAP_EXIT = 134
FAILURE_EXIT = 1

OUTPUT_TRUNCATED_NOTE = "Output limit exceeded: the program output was truncated."
NOT_RUN_MESSAGE = "Not run: this request's execution time budget was used up by earlier test cases."


def timeout_note(seconds: float) -> str:
    return f"Time limit exceeded: the program ran longer than {seconds:g} seconds."


def join_err(stderr: str, note: str) -> str:
    if not note:
        return stderr
    if stderr and not stderr.endswith("\n"):
        stderr += "\n"
    return stderr + note


@dataclass(frozen=True)
class RawRun:
    """What a runtime observed for one program run, before classification."""

    stdout: str
    stderr: str
    exit_code: int
    duration_ms: int = 0
    timed_out: bool = False
    truncated: bool = False
    trap: str = ""          # a fatal runtime fault (segfault, stack overflow, ...)
    crashed: bool = False   # abnormal termination without a trap description


def from_run(raw: RawRun, *, engine: str, timeout: float, trap_note: str | None = None) -> CaseResult:
    """Classify a run: timeout > runtime fault > completed (check exit code)."""
    notes = []
    if raw.timed_out:
        notes.append(timeout_note(timeout))
    if raw.truncated:
        notes.append(OUTPUT_TRUNCATED_NOTE)
    if raw.trap:
        notes.append(trap_note or f"Runtime error: {raw.trap}.")
    stderr = join_err(raw.stderr, "\n".join(notes))
    if raw.timed_out:
        status, exit_code = CaseStatus.TIMEOUT, TIMEOUT_EXIT
    elif raw.trap or raw.crashed:
        status, exit_code = CaseStatus.RUNTIME_ERROR, raw.exit_code or TRAP_EXIT
    else:
        status, exit_code = CaseStatus.OK, raw.exit_code
    return CaseResult(status=status, stdout=raw.stdout, stderr=stderr, exit_code=int(exit_code),
                      duration_ms=int(raw.duration_ms), engine=engine)


def timed_out(*, engine: str, timeout: float, stdout: str = "", stderr: str = "", duration_ms: int = 0) -> CaseResult:
    return CaseResult(status=CaseStatus.TIMEOUT, stdout=stdout, stderr=join_err(stderr, timeout_note(timeout)),
                      exit_code=TIMEOUT_EXIT, duration_ms=duration_ms, engine=engine)


def compile_error(diagnostics: str, *, engine: str, duration_ms: int = 0) -> CaseResult:
    return CaseResult(status=CaseStatus.COMPILE_ERROR, stderr=diagnostics or "Compilation failed.",
                      exit_code=FAILURE_EXIT, duration_ms=duration_ms, engine=engine)


def not_run(*, engine: str) -> CaseResult:
    return CaseResult(status=CaseStatus.NOT_RUN, stderr=NOT_RUN_MESSAGE, exit_code=TIMEOUT_EXIT, engine=engine)


def from_error(error: SandboxError, *, label: str, engine: str) -> CaseResult:
    return CaseResult(status=error.status, stderr=error.user_message(label), exit_code=FAILURE_EXIT, engine=engine)
