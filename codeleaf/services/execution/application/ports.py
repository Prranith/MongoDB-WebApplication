"""What the execution use cases need from the runtimes (implemented in infrastructure)."""

from __future__ import annotations

from collections.abc import Iterable
from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import Protocol

from codeleaf.contracts.execution import CaseResult, ExecutionRequest, Language
from codeleaf.services.execution.domain.budget import BatchBudget
from codeleaf.services.execution.domain.model import RunLimits


@dataclass(frozen=True)
class RunJob:
    """One batch handed to a runner: compile once, run once per stdin."""

    language: Language
    source: str
    stdins: tuple[str, ...]
    filename: str
    limits: RunLimits
    budget: BatchBudget


class LanguageRunner(Protocol):
    """Strategy for one runtime. Registered in a ``RunnerRegistry`` per language.

    ``run`` returns exactly one result per stdin. Whole-batch problems are
    raised as ``domain.errors.SandboxError`` subclasses, never encoded in text.
    """

    @property
    def languages(self) -> tuple[Language, ...]: ...

    @property
    def engine(self) -> str: ...

    def run(self, job: RunJob) -> list[CaseResult]: ...

    def ready(self) -> bool:
        """True when a run would not have to prepare the runtime first."""

    def prepare(self) -> None:
        """Prepare the runtime now (blocking). Raises ``SandboxError`` on failure."""

    def warm_by_default(self) -> bool:
        """Whether the ``auto`` prewarm policy should prepare this runtime."""


class SourcePrecheck(Protocol):
    """Strategy: a language-specific rule checked before a program is admitted.

    Registered per language (see ``application/prechecks.py``); the executor
    stays language-agnostic and only asks the registered check, if any.
    """

    def check(self, request: ExecutionRequest) -> str | None:
        """A user-facing problem that rejects the program, or None to run it."""


class Admission(Protocol):
    def slot(self, timeout: float) -> AbstractContextManager[bool]:
        """Hold one execution slot; yields False when none became free in time."""


class TrustedJavaRunner(Protocol):
    """Runs a constant, server-owned Java program without the bytecode verifier.

    Only the health probe uses it, to check the OS-level sandbox itself.
    """

    def run_trusted_java(self, source: str) -> CaseResult | None:
        """None when no JDK is bundled."""

    def isolation_mode(self) -> str: ...


class ProbeExecutor(Protocol):
    def execute(self, request: ExecutionRequest, *, publish: bool = True) -> list[CaseResult]: ...

    def languages(self) -> tuple[Language, ...]: ...

    def wait_ready(self, languages: Iterable[Language], timeout: float) -> list[Language]: ...
