"""Extension points of the grading service.

* :class:`QuestionGrader` — one strategy per question type. Supporting a new
  type means writing a class and registering it in ``module.py``.
* :class:`DriverMerger` — how a language combines a student's function with
  the question's driver program (implemented in ``infrastructure``).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Protocol

from codeleaf.contracts.assessment import Answer, GradableQuestion, GradeResult, GradingOptions, QuestionType

Datasets = Mapping[str, Sequence[Mapping[str, Any]]]

#: Shared immutable default for ``options`` parameters.
DEFAULT_OPTIONS = GradingOptions()


class QuestionGrader(Protocol):
    question_type: QuestionType

    def grade(self, question: GradableQuestion, answer: Answer, *, datasets: Datasets | None,
              options: GradingOptions) -> GradeResult: ...


class DriverMerger(Protocol):
    def merge(self, code: str, driver_code: str) -> str:
        """One program made of the student's ``code`` and the ``driver_code``."""
