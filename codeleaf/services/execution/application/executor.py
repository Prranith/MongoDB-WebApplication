"""``CodeExecutor``: validate, admit, dispatch to the language's runner, map failures."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass

from codeleaf.common import progress
from codeleaf.common.events import EventBus
from codeleaf.common.logging import get_logger
from codeleaf.contracts.events import CodeExecuted
from codeleaf.contracts.execution import CaseResult, CaseStatus, ExecutionRequest, Language
from codeleaf.services.execution.application.ports import Admission, RunJob, SourcePrecheck
from codeleaf.services.execution.application.prechecks import DEFAULT_PRECHECKS
from codeleaf.services.execution.application.registry import RunnerRegistry
from codeleaf.services.execution.application.warmup import Warmup
from codeleaf.services.execution.domain import results
from codeleaf.services.execution.domain.budget import BatchBudget
from codeleaf.services.execution.domain.errors import RuntimeUnavailable, SandboxError, UnavailableReason
from codeleaf.services.execution.domain.model import PrewarmPolicy, RunLimits, label

log = get_logger(__name__)

_REFUSED = frozenset({CaseStatus.UNAVAILABLE, CaseStatus.UNSUPPORTED, CaseStatus.RESTRICTED})


@dataclass(frozen=True)
class ExecutionPolicy:
    enabled: bool = True
    limits: RunLimits = RunLimits()
    batch_budget_seconds: float = 35.0
    prewarm: PrewarmPolicy = PrewarmPolicy()


class SandboxExecutor:
    """Implements :class:`codeleaf.contracts.execution.CodeExecutor`.

    ``_run`` is the language-agnostic Template for every run; language rules
    plug in as ``SourcePrecheck`` strategies and runners as ``LanguageRunner``
    strategies.
    """

    def __init__(self, registry: RunnerRegistry, *, admission: Admission, warmup: Warmup, policy: ExecutionPolicy,
                 events: EventBus | None = None, monotonic: Callable[[], float] = time.monotonic,
                 prechecks: Mapping[Language, SourcePrecheck] = DEFAULT_PRECHECKS) -> None:
        self._registry = registry
        self._prechecks = prechecks
        self._admission = admission
        self._warmup = warmup
        self._policy = policy
        self._events = events
        self._now = monotonic

    # CodeExecutor -----------------------------------------------------------
    def execute(self, request: ExecutionRequest, *, publish: bool = True) -> list[CaseResult]:
        stdins = tuple(str(item or "") for item in request.stdins)
        if not stdins:
            return []
        started = self._now()
        name = label(request.language)
        total = len(stdins)
        progress.report(0.04, f"Validating {name} program", f"{total} input{'s' if total != 1 else ''}", "validate")
        outcome = self._run(request, stdins, name)
        elapsed = self._now() - started
        ending, stage = _ending(outcome)
        progress.report(1.0, ending, f"{_engine(outcome)} · {_elapsed(elapsed)}", stage)
        log.info("code_executed", language=request.language.value, cases=total, engine=_engine(outcome),
                 statuses=sorted({r.status.value for r in outcome}), ms=int(elapsed * 1000))
        if publish and self._events is not None:
            self._events.publish(CodeExecuted(language=request.language.value, cases=total,
                                              ok=all(r.ok for r in outcome)))
        return outcome

    def languages(self) -> tuple[Language, ...]:
        return self._registry.languages()

    def prewarm(self, languages: Iterable[Language] = ()) -> None:
        if not self._policy.enabled:
            return
        chosen = tuple(languages)
        if chosen:
            self._warmup.start(chosen)
        else:
            self._warmup.start_policy(self._policy.prewarm)

    def wait_ready(self, languages: Iterable[Language], timeout: float) -> list[Language]:
        if not self._policy.enabled:
            return []
        return self._warmup.wait(languages, timeout)

    def is_ready(self, language: Language) -> bool:
        return self._policy.enabled and self._registry.has(language) and self._registry.get(language).ready()

    # Internals --------------------------------------------------------------
    def _run(self, request: ExecutionRequest, stdins: tuple[str, ...], name: str) -> list[CaseResult]:
        engine = "unavailable"
        try:
            if not self._policy.enabled:
                raise RuntimeUnavailable(UnavailableReason.DISABLED)
            runner = self._registry.get(request.language)
            engine = runner.engine
            precheck = self._prechecks.get(request.language)
            problem = precheck.check(request) if precheck else None
            if problem:
                progress.report(1.0, "Program rejected before execution", problem, "error")
                return [results.compile_error(problem, engine=engine) for _ in stdins]
            budget = BatchBudget(self._policy.batch_budget_seconds, now=self._now)
            with self._admission.slot(timeout=self._policy.batch_budget_seconds) as admitted:
                if not admitted:
                    raise RuntimeUnavailable(UnavailableReason.BUSY)
                job = RunJob(language=request.language, source=request.source, stdins=stdins,
                             filename=request.filename, limits=self._policy.limits, budget=budget)
                with progress.span(0.06, 0.98):
                    produced = list(runner.run(job))
            return _complete(produced, len(stdins), engine)
        except SandboxError as exc:
            log.info("code_not_executed", language=request.language.value, status=exc.status.value,
                     reason=str(exc)[:300])
            return [results.from_error(exc, label=name, engine=engine) for _ in stdins]
        except Exception:  # noqa: BLE001 - a runtime bug must never fail the request
            log.exception("code_execution_failed", language=request.language.value)
            error = RuntimeUnavailable(UnavailableReason.INTERNAL, "built-in runtime error")
            return [results.from_error(error, label=name, engine=engine) for _ in stdins]


def _complete(produced: list[CaseResult], expected: int, engine: str) -> list[CaseResult]:
    """Defensive: a runner must return one result per input."""
    if len(produced) >= expected:
        return produced[:expected]
    return produced + [results.not_run(engine=engine) for _ in range(expected - len(produced))]


def _ending(outcome: list[CaseResult]) -> tuple[str, str]:
    """(label, stage) of the last progress event. A program that ran and failed did finish."""
    if any(r.status in _REFUSED for r in outcome):
        return "Execution could not be completed", "error"
    if all(r.status is CaseStatus.COMPILE_ERROR for r in outcome):
        return "Compilation failed", "error"
    return "Execution finished", "done"


def _engine(outcome: list[CaseResult]) -> str:
    return next((r.engine for r in outcome if r.engine), "unknown")


def _elapsed(seconds: float) -> str:
    return f"{seconds * 1000:.0f} ms" if seconds < 1 else f"{seconds:.1f} s"
