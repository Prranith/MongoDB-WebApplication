"""Java ``LanguageRunner``: an ordered chain of engines (OpenJDK, then TeaVM).

The first available engine runs the batch; if it turns out to be unavailable
on this instance (for example the JVM will not start) the next one is tried.
Program results, compile errors and refusals from an engine are final.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Protocol

from codeleaf.common import progress
from codeleaf.contracts.execution import CaseResult, Language
from codeleaf.services.execution.application.ports import RunJob
from codeleaf.services.execution.domain import java_naming
from codeleaf.services.execution.domain.budget import BatchBudget
from codeleaf.services.execution.domain.errors import RuntimeUnavailable, UnavailableReason
from codeleaf.services.execution.domain.model import RunLimits


class JavaEngine(Protocol):
    name: str

    def available(self) -> bool: ...

    def ready(self) -> bool: ...

    def prepare(self, limits: RunLimits) -> None: ...

    def run(self, source: str, stdins: Sequence[str], *, main_file: str, entry_class: str, limits: RunLimits,
            budget: BatchBudget, trusted: bool = False) -> list[CaseResult]: ...


class JavaRunner:
    languages = (Language.JAVA,)

    def __init__(self, engines: Sequence[JavaEngine], *, limits: RunLimits) -> None:
        self._engines = list(engines)
        self._limits = limits

    @property
    def engine(self) -> str:
        current = self._available()
        return current[0].name if current else (self._engines[0].name if self._engines else "java")

    def ready(self) -> bool:
        current = self._available()
        return bool(current) and current[0].ready()

    def prepare(self) -> None:
        current = self._available()
        if not current:
            raise RuntimeUnavailable(UnavailableReason.MISSING_ASSET, "no Java runtime is bundled")
        current[0].prepare(self._limits)

    def warm_by_default(self) -> bool:
        """Warm JVMs make the first Java run fast; TeaVM needs no preparation."""
        current = self._available()
        return bool(current) and current[0].name == "openjdk"

    def run(self, job: RunJob) -> list[CaseResult]:
        entry = java_naming.entry_class(job.source, job.filename)
        main_file = java_naming.main_file_name(job.source, job.filename)
        last: RuntimeUnavailable | None = None
        engines = self._available()
        for engine in engines:
            try:
                return engine.run(job.source, job.stdins, main_file=main_file, entry_class=entry, limits=job.limits,
                                  budget=job.budget)
            except RuntimeUnavailable as exc:
                last = exc
                if engine is not engines[-1]:
                    progress.report(0.08, "Switching to the other Java runtime", exc.detail, "prepare")
        raise last or RuntimeUnavailable(UnavailableReason.MISSING_ASSET, "no Java runtime is bundled")

    def run_trusted(self, source: str, *, budget: BatchBudget) -> CaseResult | None:
        """Run a constant server-owned program on OpenJDK without the verifier (health probe only)."""
        engine = next((e for e in self._available() if e.name == "openjdk"), None)
        if engine is None:
            return None
        return engine.run(source, [""], main_file=java_naming.main_file_name(source), entry_class="",
                          limits=self._limits, budget=budget, trusted=True)[0]

    def _available(self) -> list[JavaEngine]:
        return [engine for engine in self._engines if engine.available()]
