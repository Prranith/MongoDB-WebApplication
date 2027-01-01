"""Request bodies of the exam API (camelCase on the wire)."""

from __future__ import annotations

from typing import Any

from pydantic import ConfigDict, Field

from codeleaf.common.errors import ValidationFailed
from codeleaf.common.http.schema import ApiModel
from codeleaf.common.ids import short_hex
from codeleaf.contracts.assessment import QuestionType, TemplateType
from codeleaf.contracts.execution import Language
from codeleaf.services.exam.application.authoring import ScheduleRequest
from codeleaf.services.exam.domain.paper import (
    MAX_QUESTIONS,
    CodingPart,
    McqPart,
    QueryPart,
    Question,
    TemplateSpec,
    TestCaseSpec,
)
from codeleaf.services.exam.domain.participant import JoinForm
from codeleaf.services.exam.domain.submission import SubmittedAnswer


class RawTextModel(ApiModel):
    """Code, test data and queries keep their whitespace exactly."""

    model_config = ConfigDict(**{**ApiModel.model_config, "str_strip_whitespace": False})


# Exams -----------------------------------------------------------------------
class SettingsIn(ApiModel):
    timed: bool | None = None
    duration_minutes: int | float | str | None = None
    fullscreen_required: bool | None = None
    block_copy_paste: bool | None = None
    max_fullscreen_exits: int | float | str | None = None
    max_copy_paste_attempts: int | float | str | None = None
    reveal_hidden_failures: bool | None = None
    strict_proctoring: bool | None = None

    def changes(self) -> dict[str, Any]:
        return self.model_dump(exclude_none=True)


class ScheduleIn(ApiModel):
    start_at: int | float | str | None = Field(None, description="Epoch seconds/milliseconds or ISO-8601; null clears")
    confirmed: bool = False
    tz_offset_minutes: int = 0
    tz_label: str = Field("UTC", max_length=64)

    def request(self) -> ScheduleRequest:
        return ScheduleRequest(self.start_at, self.confirmed, self.tz_offset_minutes, self.tz_label)


class CreateExamIn(ApiModel):
    title: str = Field(min_length=1, max_length=120)
    settings: SettingsIn | None = None
    room_id: str = Field("", max_length=32)
    reservation_token: str = Field("", max_length=200)
    schedule: ScheduleIn | None = None


class EmailRequestIn(ApiModel):
    kind: str = Field("details", pattern="^(details|results)$")
    tz_offset_minutes: int = Field(0, ge=-840, le=840)
    tz_label: str = Field("", max_length=12)


class StartIn(ApiModel):
    override_schedule: bool = False
    tz_offset_minutes: int = 0
    tz_label: str = Field("UTC", max_length=64)


# Paper -------------------------------------------------------------------------
class McqIn(ApiModel):
    options: list[str] = Field(default_factory=list, max_length=20)
    correct_options: list[int] = Field(default_factory=list, max_length=20)
    multi_select: bool = False
    partial_credit: bool = False


class TemplateIn(RawTextModel):
    starter_code: str = ""
    driver_code: str = ""
    editorial_code: str = ""


class TestCaseIn(RawTextModel):
    input: str = ""
    expected_output: str = ""
    is_sample: bool = False


class CodingIn(ApiModel):
    allowed_languages: list[str] = Field(default_factory=list, max_length=10)
    template_type: str = TemplateType.SCRATCH.value
    templates: dict[str, TemplateIn] = Field(default_factory=dict)
    test_cases: list[TestCaseIn] = Field(default_factory=list, max_length=100)
    default_language: str | None = Field(None, max_length=20)


class QueryIn(RawTextModel):
    dataset_ids: list[str] = Field(default_factory=list, max_length=20)
    expected_query: str = ""
    order_sensitive: bool = False


class QuestionIn(ApiModel):
    id: str | None = Field(None, max_length=64)
    type: str
    title: str = Field("", max_length=300)
    text: str = Field("", max_length=20_000)
    marks: float = Field(1, ge=0, le=1000)
    media_ids: list[str] = Field(default_factory=list, max_length=20)
    mcq: McqIn | None = None
    coding: CodingIn | None = None
    query: QueryIn | None = None

    def to_domain(self) -> Question:
        try:
            kind = QuestionType(self.type)
        except ValueError as exc:
            raise ValidationFailed(f"Unknown question type {self.type!r}") from exc
        mcq = coding = query = None
        if kind is QuestionType.MCQ and self.mcq:
            mcq = McqPart(tuple(self.mcq.options), tuple(dict.fromkeys(self.mcq.correct_options)),
                          self.mcq.multi_select, self.mcq.partial_credit)
        if kind is QuestionType.CODING and self.coding:
            coding = CodingPart(
                allowed_languages=tuple(dict.fromkeys(_language(v) for v in self.coding.allowed_languages)),
                test_cases=tuple(TestCaseSpec(c.input, c.expected_output, c.is_sample) for c in self.coding.test_cases),
                template_type=_template(self.coding.template_type),
                templates={_language(k): TemplateSpec(t.starter_code, t.driver_code, t.editorial_code)
                           for k, t in self.coding.templates.items()},
                default_language=_language(self.coding.default_language) if self.coding.default_language else None)
        if kind in (QuestionType.MONGO_QUERY, QuestionType.SQL_QUERY) and self.query:
            query = QueryPart(tuple(dict.fromkeys(self.query.dataset_ids)), self.query.expected_query,
                              self.query.order_sensitive)
        return Question(id=self.id or short_hex(8), type=kind, marks=float(self.marks), title=self.title,
                        text=self.text, media_ids=tuple(dict.fromkeys(self.media_ids)), mcq=mcq, coding=coding,
                        query=query)


class PaperIn(ApiModel):
    questions: list[QuestionIn] = Field(default_factory=list, max_length=MAX_QUESTIONS)

    def to_domain(self) -> tuple[Question, ...]:
        return tuple(q.to_domain() for q in self.questions)


class DatasetIn(ApiModel):
    name: str = Field(min_length=1, max_length=80)
    documents: list[Any] = Field(default_factory=list)


class TestCaseOutputsIn(RawTextModel):
    language: str
    editorial_code: str = Field(min_length=1)
    template_type: str = TemplateType.SCRATCH.value
    driver_code: str = ""
    inputs: list[str] = Field(default_factory=list, max_length=100)


# Participants --------------------------------------------------------------------
class JoinIn(ApiModel):
    name: str = Field(max_length=100)
    roll_no: str = Field(max_length=40)
    branch: str = Field(max_length=80)
    section: str | None = Field(None, max_length=20)

    def form(self) -> JoinForm:
        return JoinForm.parse(self.name, self.roll_no, self.branch, self.section)


class WithdrawIn(ApiModel):
    reason: str = Field("", max_length=200)


# Work -----------------------------------------------------------------------------
class AnswerIn(RawTextModel):
    selected_options: list[int] = Field(default_factory=list, max_length=20)
    code: str = ""
    language: str = ""
    query: str = ""

    def to_domain(self) -> SubmittedAnswer:
        return SubmittedAnswer(tuple(self.selected_options), self.code, self.language.strip(), self.query)


class SubmissionIn(ApiModel):
    question_id: str = Field(min_length=1, max_length=64)
    answer: AnswerIn = Field(default_factory=AnswerIn)
    autosave: bool = False
    dry_run: bool = False
    submission_key: str = Field("", max_length=100)


class RunIn(RawTextModel):
    question_id: str = Field(min_length=1, max_length=64)
    language: str
    code: str = ""
    mode: str = "samples"
    stdin: str | None = None
    stdins: list[str] | None = Field(None, max_length=20)

    def inputs(self) -> list[str]:
        if self.stdins:
            return list(self.stdins)
        return [self.stdin] if self.stdin not in (None, "") else []


class QueryRunIn(RawTextModel):
    query: str = Field(min_length=1, max_length=20_000)
    kind: str | None = Field(None, description="mongo_query | sql_query; defaults to the question's type")
    question_id: str | None = None
    dataset_ids: list[str] = Field(default_factory=list, max_length=20)
    limit: int = Field(100, ge=1, le=1000)


def _language(raw: str) -> Language:
    try:
        return Language.parse(raw)
    except ValueError as exc:
        raise ValidationFailed(str(exc)) from exc


def _template(raw: str) -> TemplateType:
    try:
        return TemplateType(raw or TemplateType.SCRATCH.value)
    except ValueError as exc:
        raise ValidationFailed(f"Unknown template type {raw!r}") from exc
