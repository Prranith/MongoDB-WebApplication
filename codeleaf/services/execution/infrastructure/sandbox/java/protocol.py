"""The line protocol spoken with ``CodeLeafJavaServer`` (see the Java source).

request:  REQ [TRUSTED] / FILE name b64 / TIMEOUT ms / LIMIT bytes / STDIN b64 ... / END
reply:    STAGE compile | STAGE run i / DIAG kind line col file b64 ... COMPILE_ERROR /
          RESTRICTED b64 / COMPILED main / CASE i exit flags b64out b64err /
          EXITED i flags b64out b64err / DONE [recycle]

:class:`BatchSession` consumes one reply over a :class:`LineChannel` and
produces typed results; it knows nothing about processes or pools, so it is
unit-tested with a scripted channel.
"""

from __future__ import annotations

import base64
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import ClassVar, Protocol

from codeleaf.common import progress
from codeleaf.contracts.execution import CaseResult
from codeleaf.services.execution.domain import results
from codeleaf.services.execution.domain.budget import case_text
from codeleaf.services.execution.domain.errors import Restricted, SandboxError, Unsupported
from codeleaf.services.execution.domain.model import RunLimits

TIMEOUT = "\x00timeout"   # sentinel returned by LineChannel.read when nothing arrived in time
ENGINE = "openjdk"

# Modules the trimmed JDK does not bundle: importing them is "unsupported", not a program bug.
_UNBUNDLED_PACKAGES = ("java.awt", "javax.swing", "java.applet", "javax.imageio", "java.rmi", "java.net.http",
                       "javax.script", "java.sql", "javax.sql", "javax.xml", "org.w3c.dom", "org.xml.sax",
                       "java.beans", "javax.sound")


class LineChannel(Protocol):
    def read(self, timeout: float) -> str | None:
        """Next line, ``None`` when the process ended, :data:`TIMEOUT` when nothing arrived."""

    def kill(self) -> None: ...

    def exit_code(self) -> int:
        """Wait for the ended process and return its exit status."""


def b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def unb64(text: str) -> str:
    return base64.b64decode(text.encode("ascii")).decode("utf-8", "replace")


def encode_request(files: Mapping[str, str], stdins: Sequence[str], limits: RunLimits, *, trusted: bool = False) -> str:
    lines = ["REQ"] + (["TRUSTED"] if trusted else [])
    lines += [f"FILE {name} {b64(source)}" for name, source in files.items()]
    lines += [f"TIMEOUT {int(limits.run_timeout * 1000)}", f"LIMIT {limits.output_limit}"]
    lines += [f"STDIN {b64(value)}" for value in stdins]
    lines.append("END")
    return "\n".join(lines) + "\n"


def fields(text: str, count: int) -> list[str]:
    """Split a protocol line; Base64 fields may be empty, so pad missing ones."""
    parts = text.strip(" ").split(" ")
    parts = [part for part in parts if part != ""] if len(parts) > count else parts
    return (parts + [""] * count)[:count]


def format_diagnostics(diagnostics: Sequence[tuple[str, int, int, str, str]], files: Mapping[str, str]) -> str:
    out = []
    for kind, line, column, name, message in diagnostics:
        out.append(f"{name}:{line or '?'}: {'error' if kind == 'ERROR' else kind.lower()}: {message}")
        source = files.get(name)
        if source and line:
            rows = source.splitlines()
            if line <= len(rows):
                out.append(rows[line - 1])
                if column:
                    out.append(" " * (column - 1) + "^")
    errors = sum(1 for d in diagnostics if d[0] == "ERROR")
    if errors:
        out.append(f"{errors} error{'s' if errors != 1 else ''}")
    return "\n".join(out) or "Java compilation failed."


def missing_module(diagnostics: str) -> str | None:
    if "does not exist" not in diagnostics:
        return None
    return next((name for name in _UNBUNDLED_PACKAGES if f"package {name}" in diagnostics), None)


@dataclass
class BatchOutcome:
    cases: dict[int, CaseResult] = field(default_factory=dict)  # position in this batch -> result
    resume_from: int | None = None   # first position still to run in a fresh server; None when complete
    healthy: bool = False            # the server may be reused
    compile_error: str | None = None
    error: SandboxError | None = None


@dataclass
class _Reply:
    """State accumulated while one reply is read."""
    outcome: BatchOutcome = field(default_factory=BatchOutcome)
    diagnostics: list[tuple[str, int, int, str, str]] = field(default_factory=list)
    position: int = 0   # next case position the server will report


class BatchSession:
    """Reads one reply. ``total``/``offset`` only shape progress labels.

    Each reply message kind has one handler, looked up in :attr:`_HANDLERS`; a
    handler returns the finished :class:`BatchOutcome`, or ``None`` to keep
    reading. A new message kind is a new handler plus a table entry.
    """

    def __init__(self, channel: LineChannel, files: Mapping[str, str], batch_size: int, limits: RunLimits, *,
                 total: int, offset: int = 0) -> None:
        self._channel = channel
        self._files = files
        self._size = batch_size
        self._limits = limits
        self._total = total
        self._offset = offset
        self._case_started = time.monotonic()

    def read(self) -> BatchOutcome:
        reply = _Reply()
        while True:
            line = self._channel.read(self._limits.compile_timeout if reply.position == 0
                                      else self._limits.run_timeout + 3)
            if line == TIMEOUT:
                return self._on_timeout(reply)
            if line is None:
                return self._on_process_ended(reply)
            kind, _, rest = line.partition(" ")
            handler = self._HANDLERS.get(kind)
            finished = handler(self, reply, rest) if handler else None
            if finished is not None:
                return finished

    # -- channel events ------------------------------------------------------------------------

    def _on_timeout(self, reply: _Reply) -> BatchOutcome:
        self._channel.kill()
        if reply.position < self._size:
            reply.outcome.cases[reply.position] = results.timed_out(engine=ENGINE, timeout=self._limits.run_timeout)
        reply.outcome.resume_from = self._next(reply.position + 1)
        return reply.outcome

    def _on_process_ended(self, reply: _Reply) -> BatchOutcome:
        # The JVM ended: a crash (System.exit is reported by EXITED first).
        code = self._channel.exit_code()
        if reply.position < self._size and reply.position not in reply.outcome.cases:
            reply.outcome.cases[reply.position] = results.from_run(
                results.RawRun("", f"The Java runtime stopped unexpectedly (exit {code}).", code or 1,
                               crashed=True), engine=ENGINE, timeout=self._limits.run_timeout)
        reply.outcome.resume_from = self._next(reply.position + 1)
        return reply.outcome

    # -- message handlers ----------------------------------------------------------------------

    def _on_stage(self, reply: _Reply, rest: str) -> None:
        self._report_stage(rest)

    def _on_diag(self, reply: _Reply, rest: str) -> None:
        parts = fields(rest, 5)
        reply.diagnostics.append((parts[0], int(parts[1] or 0), int(parts[2] or 0), parts[3], unb64(parts[4])))

    def _on_compile_error(self, reply: _Reply, rest: str) -> BatchOutcome:
        text = format_diagnostics(reply.diagnostics, self._files)
        package = missing_module(text)
        if package:
            reply.outcome.error = Unsupported(f"the Java module {package}, which is not bundled")
        else:
            reply.outcome.compile_error = text
        return self._finish_early(reply.outcome)

    def _on_restricted(self, reply: _Reply, rest: str) -> BatchOutcome:
        reply.outcome.error = Restricted(unb64(rest))
        return self._finish_early(reply.outcome)

    def _on_compiled(self, reply: _Reply, rest: str) -> None:
        progress.report(0.4, "Loading the compiled program", f"main class {rest}", "load")

    def _on_case(self, reply: _Reply, rest: str) -> BatchOutcome | None:
        index, exit_code, flags, out, err = fields(rest, 5)
        reply.position = int(index) + 1
        reply.outcome.cases[int(index)] = self._case(out, err, int(exit_code), flags)
        if "T" in flags:   # the server halts after a time limit
            reply.outcome.resume_from = self._next(reply.position)
            return reply.outcome
        return None

    def _on_exited(self, reply: _Reply, rest: str) -> BatchOutcome:
        index, flags, out, err = fields(rest, 4)
        reply.position = int(index) + 1
        reply.outcome.cases[int(index)] = self._case(out, err, self._channel.exit_code(), flags)
        reply.outcome.resume_from = self._next(reply.position)
        return reply.outcome

    def _on_done(self, reply: _Reply, rest: str) -> BatchOutcome:
        reply.outcome.healthy = rest != "recycle"
        reply.outcome.resume_from = self._next(reply.position)
        return reply.outcome

    _HANDLERS: ClassVar[dict[str, Callable[[BatchSession, _Reply, str], BatchOutcome | None]]] = {
        "STAGE": _on_stage,
        "DIAG": _on_diag,
        "COMPILE_ERROR": _on_compile_error,
        "RESTRICTED": _on_restricted,
        "COMPILED": _on_compiled,
        "CASE": _on_case,
        "EXITED": _on_exited,
        "DONE": _on_done,
    }

    def _case(self, out: str, err: str, exit_code: int, flags: str) -> CaseResult:
        elapsed = int((time.monotonic() - self._case_started) * 1000)
        return results.from_run(results.RawRun(stdout=unb64(out), stderr=unb64(err), exit_code=exit_code,
                                               duration_ms=elapsed, timed_out="T" in flags, truncated="L" in flags),
                                engine=ENGINE, timeout=self._limits.run_timeout)

    def _finish_early(self, outcome: BatchOutcome) -> BatchOutcome:
        """Compile errors and verifier refusals are followed by DONE; keep the server."""
        for _ in range(5):
            line = self._channel.read(5.0)
            if line is None or line == TIMEOUT:
                return outcome
            if line.startswith("DONE"):
                outcome.healthy = line.strip() == "DONE"
                return outcome
        return outcome

    def _next(self, position: int) -> int | None:
        return position if position < self._size else None

    def _report_stage(self, rest: str) -> None:
        if rest == "compile":
            progress.report(0.22, f"Compiling {next(iter(self._files), 'the program')}", "javac, in memory", "compile")
        elif rest.startswith("run"):
            self._case_started = time.monotonic()
            index = int(fields(rest, 2)[1] or 0) + self._offset
            progress.report(0.45 + 0.5 * index / max(1, self._total), f"Running {case_text(index, self._total)}",
                            "java", "run")
