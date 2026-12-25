"""Turns a student's answer into a runnable program and runs it in one batch."""

from __future__ import annotations

from collections.abc import Sequence

from codeleaf.common.errors import ValidationFailed
from codeleaf.contracts.assessment import CodingKey, TemplateType
from codeleaf.contracts.execution import CaseResult, CaseStatus, CodeExecutor, ExecutionRequest, Language
from codeleaf.services.grading.application.registry import DriverMergerRegistry

MISSING_RESULT = "The runtime returned no result for this input."


def ensure_allowed(key: CodingKey, language: Language | None) -> Language:
    """The answer's language, if the question accepts it.

    A question with no ``allowed_languages`` accepts every language.
    """
    if language is None:
        raise ValidationFailed("Choose a programming language", details={"fields": {"language": "required"}})
    if key.allowed_languages and language not in key.allowed_languages:
        allowed = ", ".join(lang.value for lang in key.allowed_languages)
        raise ValidationFailed(f"{language.value} is not allowed for this question (allowed: {allowed})",
                               details={"fields": {"language": "not allowed"}})
    return language


class CodeRunner:
    def __init__(self, executor: CodeExecutor, mergers: DriverMergerRegistry) -> None:
        self._executor = executor
        self._mergers = mergers

    def program(self, key: CodingKey, language: Language, code: str) -> str:
        """The source to execute: ``code`` merged with the driver for function-style questions."""
        if key.template_type is not TemplateType.SOLVE_FUNCTION:
            return code
        template = key.templates.get(language)
        driver = template.driver_code if template is not None else ""
        if not driver.strip():
            return code
        return self._mergers.for_language(language).merge(code, driver)

    def run(self, key: CodingKey, language: Language, code: str, stdins: Sequence[str]) -> list[CaseResult]:
        """Compile once and run once per stdin; always one result per stdin, in order."""
        inputs = tuple(str(stdin or "") for stdin in stdins)
        if not inputs:
            return []
        request = ExecutionRequest(language=language, source=self.program(key, language, code), stdins=inputs)
        results = list(self._executor.execute(request))[:len(inputs)]
        missing = CaseResult(status=CaseStatus.UNAVAILABLE, stderr=MISSING_RESULT, exit_code=1)
        return results + [missing] * (len(inputs) - len(results))
