"""The question paper: questions (with their answer keys) and its revisions."""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime

from codeleaf.common.errors import ValidationFailed
from codeleaf.contracts.assessment import QuestionType, TemplateType
from codeleaf.contracts.execution import Language
from codeleaf.services.exam.domain.errors import QuestionNotFound

MAX_QUESTIONS = 200
MAX_OPTIONS = 20
MAX_TEST_CASES = 100
MAX_CASE_CHARS = 64 * 1024
MAX_CODE_CHARS = 100 * 1024
MAX_TEXT_CHARS = 20_000
MAX_MARKS = 1000
AUDIT_LIMIT = 100
_QUESTION_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@dataclass(frozen=True)
class McqPart:
    options: tuple[str, ...]
    correct: tuple[int, ...]
    multi_select: bool = False
    partial_credit: bool = False


@dataclass(frozen=True)
class TestCaseSpec:
    input: str
    expected_output: str
    is_sample: bool = False


@dataclass(frozen=True)
class TemplateSpec:
    starter_code: str = ""
    driver_code: str = ""
    editorial_code: str = ""


@dataclass(frozen=True)
class CodingPart:
    allowed_languages: tuple[Language, ...]
    test_cases: tuple[TestCaseSpec, ...] = ()
    template_type: TemplateType = TemplateType.SCRATCH
    templates: Mapping[Language, TemplateSpec] = field(default_factory=dict)
    #: The language the paper opens in (one of ``allowed_languages``); None means the first allowed.
    default_language: Language | None = None

    @property
    def opening_language(self) -> Language | None:
        if self.default_language in self.allowed_languages:
            return self.default_language
        return self.allowed_languages[0] if self.allowed_languages else None

    @property
    def samples(self) -> tuple[TestCaseSpec, ...]:
        return tuple(case for case in self.test_cases if case.is_sample)

    def template(self, language: Language) -> TemplateSpec:
        return self.templates.get(language) or TemplateSpec()

    def require_language(self, language: Language) -> Language:
        """``language`` when this question may be answered in it; the one place the rule lives."""
        if language not in self.allowed_languages:
            raise ValidationFailed(f"{language.value} is not allowed for this question")
        return language


@dataclass(frozen=True)
class QueryPart:
    dataset_ids: tuple[str, ...]
    expected_query: str = ""
    order_sensitive: bool = False


@dataclass(frozen=True)
class Question:
    id: str
    type: QuestionType
    marks: float
    title: str = ""
    text: str = ""
    media_ids: tuple[str, ...] = ()
    mcq: McqPart | None = None
    coding: CodingPart | None = None
    query: QueryPart | None = None

    @property
    def is_query(self) -> bool:
        return self.type in (QuestionType.MONGO_QUERY, QuestionType.SQL_QUERY)

    def answer_key_fingerprint(self) -> tuple | None:
        """What a frozen answer key depends on; a change needs a fresh key."""
        if not self.is_query or self.query is None:
            return None
        return self.type.value, self.query.expected_query.strip(), self.query.dataset_ids

    def validate(self, dataset_ids: frozenset[str]) -> None:
        where = f"Question {self.id}"
        if not _QUESTION_ID.match(self.id):
            raise ValidationFailed(f"{where}: ids may use letters, digits, '-' and '_' (max 64)")
        if not 0 <= self.marks <= MAX_MARKS:
            raise ValidationFailed(f"{where}: marks must be between 0 and {MAX_MARKS}")
        if len(self.text) > MAX_TEXT_CHARS or len(self.title) > 300:
            raise ValidationFailed(f"{where}: the text is too long")
        part = {QuestionType.MCQ: self.mcq, QuestionType.CODING: self.coding}.get(self.type, self.query)
        if part is None:
            raise ValidationFailed(f"{where}: the {self.type.value} details are missing")
        if self.mcq is not None:
            _validate_mcq(where, self.mcq)
        if self.coding is not None:
            _validate_coding(where, self.coding)
        if self.query is not None:
            missing = [d for d in self.query.dataset_ids if d not in dataset_ids]
            if missing:
                raise ValidationFailed(f"{where}: unknown dataset {missing[0]}")
            if len(self.query.expected_query) > MAX_CODE_CHARS:
                raise ValidationFailed(f"{where}: the expected query is too long")


def _validate_mcq(where: str, part: McqPart) -> None:
    if not 2 <= len(part.options) <= MAX_OPTIONS:
        raise ValidationFailed(f"{where}: give between 2 and {MAX_OPTIONS} options")
    if not part.correct or any(not 0 <= index < len(part.options) for index in part.correct):
        raise ValidationFailed(f"{where}: mark at least one correct option")
    if not part.multi_select and len(part.correct) != 1:
        raise ValidationFailed(f"{where}: a single-choice question has exactly one correct option")


def _validate_coding(where: str, part: CodingPart) -> None:
    if not part.allowed_languages:
        raise ValidationFailed(f"{where}: allow at least one language")
    if len(part.test_cases) > MAX_TEST_CASES:
        raise ValidationFailed(f"{where}: at most {MAX_TEST_CASES} test cases")
    for case in part.test_cases:
        if len(case.input) > MAX_CASE_CHARS or len(case.expected_output) > MAX_CASE_CHARS:
            raise ValidationFailed(f"{where}: a test case is larger than 64 KB")
    for template in part.templates.values():
        if max(len(template.starter_code), len(template.driver_code), len(template.editorial_code)) > MAX_CODE_CHARS:
            raise ValidationFailed(f"{where}: a code template is larger than 100 KB")


@dataclass(frozen=True)
class PaperAuditEntry:
    paper_version: str
    at: datetime
    by: str
    question_count: int
    changed_question_ids: tuple[str, ...]
    removed_question_ids: tuple[str, ...]


@dataclass(frozen=True)
class Paper:
    questions: tuple[Question, ...] = ()
    version: str = ""
    audit: tuple[PaperAuditEntry, ...] = ()

    def question(self, question_id: str) -> Question:
        for question in self.questions:
            if question.id == question_id:
                return question
        raise QuestionNotFound()

    def find(self, question_id: str) -> Question | None:
        return next((q for q in self.questions if q.id == question_id), None)

    @property
    def max_score(self) -> float:
        return float(sum(q.marks for q in self.questions))

    @property
    def languages(self) -> tuple[Language, ...]:
        found = {lang for q in self.questions if q.coding for lang in q.coding.allowed_languages}
        return tuple(sorted(found, key=lambda lang: lang.value))

    def revise(self, questions: tuple[Question, ...], *, version: str, at: datetime, by: str,
               dataset_ids: frozenset[str]) -> PaperRevision:
        if len(questions) > MAX_QUESTIONS:
            raise ValidationFailed(f"A paper holds at most {MAX_QUESTIONS} questions")
        ids = [q.id for q in questions]
        if len(set(ids)) != len(ids):
            raise ValidationFailed("Question ids must be unique")
        for question in questions:
            question.validate(dataset_ids)
        old = {q.id: q for q in self.questions}
        changed = tuple(sorted(q.id for q in questions if old.get(q.id) != q))
        removed = tuple(sorted(set(old) - set(ids)))
        entry = PaperAuditEntry(version, at, by, len(questions), changed, removed)
        paper = replace(self, questions=questions, version=version,
                        audit=(self.audit + (entry,))[-AUDIT_LIMIT:])
        stale_keys = tuple(q.id for q in questions
                           if q.is_query and (q.id not in old or old[q.id].answer_key_fingerprint()
                                              != q.answer_key_fingerprint()))
        dropped_keys = tuple(sorted(removed + tuple(q.id for q in questions if not q.is_query and q.id in old
                                                    and old[q.id].is_query)))
        return PaperRevision(paper, changed, removed, stale_keys, dropped_keys)


@dataclass(frozen=True)
class PaperRevision:
    paper: Paper
    changed_ids: tuple[str, ...]
    removed_ids: tuple[str, ...]
    stale_answer_keys: tuple[str, ...]     # query questions needing a fresh frozen answer
    dropped_answer_keys: tuple[str, ...]   # answer keys that no longer belong to a query question

    @property
    def substantive(self) -> bool:
        """A real edit (not a no-op save): withdraws a schedule confirmation."""
        return bool(self.changed_ids or self.removed_ids)
