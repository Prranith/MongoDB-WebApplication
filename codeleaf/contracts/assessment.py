"""Grading: the shared language between ``services.exam`` and ``services.grading``.

Exam owns questions, rooms and scores; grading owns *how an answer is
judged*. Exam hands grading the answer key of one question
(:class:`GradableQuestion`) and the student's :class:`Answer`; grading returns
a :class:`GradeResult`. Grading keeps no state.

All marks come from the stored question, never from the client.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Mapping, Protocol, Sequence

from codeleaf.contracts.execution import CaseResult, Language


class QuestionType(str, Enum):
    MCQ = "mcq"
    CODING = "coding"
    MONGO_QUERY = "mongo_query"
    SQL_QUERY = "sql_query"


class TemplateType(str, Enum):
    SCRATCH = "scratch"                # student writes a full program
    SOLVE_FUNCTION = "solve_function"  # student code is merged with a driver


class Verdict(str, Enum):
    ACCEPTED = "accepted"
    PARTIAL = "partial"
    WRONG_ANSWER = "wrong_answer"
    RUNTIME_ERROR = "runtime_error"
    TIME_LIMIT_EXCEEDED = "time_limit_exceeded"
    COMPILATION_ERROR = "compilation_error"
    RESTRICTED = "restricted"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True)
class TestCase:
    input: str
    expected_output: str
    is_sample: bool = False


@dataclass(frozen=True)
class CodeTemplate:
    starter_code: str = ""
    driver_code: str = ""
    editorial_code: str = ""


@dataclass(frozen=True)
class McqKey:
    correct_options: frozenset[str]
    multi_select: bool = False
    partial_credit: bool = False


@dataclass(frozen=True)
class CodingKey:
    test_cases: tuple[TestCase, ...]
    allowed_languages: tuple[Language, ...]
    template_type: TemplateType = TemplateType.SCRATCH
    templates: Mapping[Language, CodeTemplate] = field(default_factory=dict)


@dataclass(frozen=True)
class QueryKey:
    """The frozen expected result of a mongo or SQL question."""

    dataset_names: tuple[str, ...]          # names the student's query may reference
    expected_documents: tuple[Any, ...] = ()  # mongo: expected result documents
    expected_columns: tuple[str, ...] = ()    # sql
    expected_rows: tuple[tuple[Any, ...], ...] = ()  # sql
    order_sensitive: bool = False


@dataclass(frozen=True)
class GradableQuestion:
    id: str
    type: QuestionType
    marks: float
    mcq: McqKey | None = None
    coding: CodingKey | None = None
    query: QueryKey | None = None


@dataclass(frozen=True)
class Answer:
    selected_options: tuple[str, ...] = ()
    code: str = ""
    language: Language | None = None
    query: str = ""


@dataclass(frozen=True)
class GradingOptions:
    reveal_first_hidden_failure: bool = False  # caller has already reserved the reveal budget


@dataclass(frozen=True)
class CaseOutcome:
    index: int
    passed: bool
    hidden: bool
    verdict: Verdict
    runtime_ms: int = 0
    # Present for sample cases only; hidden cases never expose data.
    input: str | None = None
    expected_output: str | None = None
    actual_output: str | None = None


@dataclass(frozen=True)
class RevealedCase:
    """The first failing hidden case, clipped, when a reveal was requested."""

    index: int
    input: str
    expected_output: str
    actual_output: str


@dataclass(frozen=True)
class GradeResult:
    score: float
    max_score: float
    verdict: Verdict
    passed: int = 0
    total: int = 0
    cases: tuple[CaseOutcome, ...] = ()
    error: str = ""
    runtime_ms: int = 0
    revealed: RevealedCase | None = None

    @property
    def correct(self) -> bool:
        return self.verdict is Verdict.ACCEPTED


class AnswerGrader(Protocol):
    """The judging role of :class:`Grader`."""

    def grade(self, question: GradableQuestion, answer: Answer, *,
              datasets: Mapping[str, Sequence[Mapping[str, Any]]] | None = None,
              options: GradingOptions = GradingOptions()) -> GradeResult:
        """Judge an answer. ``datasets`` are required for query questions."""


class SandboxRunner(Protocol):
    """The run-and-compare role of :class:`Grader` (live runs, expected outputs)."""

    def run_code(self, key: CodingKey, language: Language, code: str, stdins: Sequence[str]) -> list[CaseResult]:
        """Run student code (merged with the driver when required) on inputs."""

    def outputs_match(self, actual: str, expected: str) -> bool:
        """The output comparison used for grading (whitespace-tolerant)."""

    def expected_outputs(self, key: CodingKey, language: Language, editorial_code: str,
                         inputs: Sequence[str]) -> list[CaseResult]:
        """Run the editorial solution to produce expected outputs for inputs."""


class Grader(AnswerGrader, SandboxRunner, Protocol):
    """Everything ``services.grading`` provides. Consumers depend on the role they use."""
