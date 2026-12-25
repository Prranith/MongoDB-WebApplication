"""Running untrusted code. Provided by ``services.execution``.

All code runs on the server in a sandbox (WebAssembly runtimes, a verified
JVM, QuickJS); nothing is sent to an external service.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Iterable, Protocol


class Language(str, Enum):
    PYTHON = "python"
    C = "c"
    CPP = "cpp"
    JAVA = "java"
    JAVASCRIPT = "javascript"

    @classmethod
    def parse(cls, raw: str) -> "Language":
        value = (raw or "").strip().lower()
        aliases = {"c++": "cpp", "py": "python", "python3": "python", "js": "javascript", "node": "javascript"}
        try:
            return cls(aliases.get(value, value))
        except ValueError as exc:
            raise ValueError(f"Unsupported language: {raw!r}") from exc


class CaseStatus(str, Enum):
    OK = "ok"                        # ran to completion (check exit_code)
    RUNTIME_ERROR = "runtime_error"
    TIMEOUT = "timeout"
    COMPILE_ERROR = "compile_error"
    RESTRICTED = "restricted"        # uses an API the sandbox forbids
    UNSUPPORTED = "unsupported"      # needs something the runtime lacks
    UNAVAILABLE = "unavailable"      # runtime not ready / execution disabled
    NOT_RUN = "not_run"              # batch time budget exhausted first


@dataclass(frozen=True)
class ExecutionRequest:
    language: Language
    source: str
    stdins: tuple[str, ...] = ("",)
    filename: str = ""
    enforce_filename: bool = False   # Java: public class must match filename


@dataclass(frozen=True)
class CaseResult:
    status: CaseStatus
    stdout: str = ""
    stderr: str = ""
    exit_code: int = 0
    duration_ms: int = 0
    engine: str = ""

    @property
    def ok(self) -> bool:
        return self.status is CaseStatus.OK and self.exit_code == 0

    @property
    def output(self) -> str:
        return self.stdout if self.stdout else self.stderr


class CodeExecutor(Protocol):
    def execute(self, request: ExecutionRequest) -> list[CaseResult]:
        """Compile once and run once per stdin; one result per stdin, in order."""

    def languages(self) -> tuple[Language, ...]: ...

    def prewarm(self, languages: Iterable[Language] = ()) -> None:
        """Start preparing runtimes in the background; returns immediately."""

    def wait_ready(self, languages: Iterable[Language], timeout: float) -> list[Language]:
        """Block up to ``timeout`` seconds; returns the languages that are ready."""
