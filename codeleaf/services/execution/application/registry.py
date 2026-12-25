"""Language -> runner lookup (Registry of ``LanguageRunner`` strategies).

Open/Closed: a new language is a new registration.
"""

from __future__ import annotations

import threading
from collections.abc import Iterable

from codeleaf.contracts.execution import Language
from codeleaf.services.execution.application.ports import LanguageRunner
from codeleaf.services.execution.domain.errors import Unsupported
from codeleaf.services.execution.domain.model import label


class RunnerRegistry:
    def __init__(self) -> None:
        self._runners: dict[Language, LanguageRunner] = {}
        self._lock = threading.Lock()

    def register(self, runner: LanguageRunner) -> None:
        with self._lock:
            taken = [language for language in runner.languages if language in self._runners]
            if taken:
                raise ValueError(f"A runner is already registered for {', '.join(t.value for t in taken)}")
            for language in runner.languages:
                self._runners[language] = runner

    def unregister(self, language: Language) -> None:
        with self._lock:
            self._runners.pop(language, None)

    def get(self, language: Language) -> LanguageRunner:
        runner = self._runners.get(language)
        if runner is None:
            raise Unsupported(f"{label(language)} is not available on this server")
        return runner

    def has(self, language: Language) -> bool:
        return language in self._runners

    def languages(self) -> tuple[Language, ...]:
        return tuple(language for language in Language if language in self._runners)

    def runners(self) -> list[LanguageRunner]:
        """Each runner once, in language order."""
        return self.runners_for(self.languages())

    def runners_for(self, languages: Iterable[Language]) -> list[LanguageRunner]:
        """The runners serving ``languages``, each once (one runner may serve several
        languages), in the given order; languages without a runner are skipped."""
        unique: list[LanguageRunner] = []
        for language in languages:
            runner = self._runners.get(language)
            if runner is not None and all(runner is not seen for seen in unique):
                unique.append(runner)
        return unique
