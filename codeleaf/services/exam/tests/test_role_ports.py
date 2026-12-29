"""Use cases against fakes of only the narrow role they declare (grader roles, standings, violations, media)."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.security import Principal
from codeleaf.contracts.assessment import GradeResult, QuestionType, Verdict
from codeleaf.contracts.execution import CaseResult, CaseStatus, Language
from codeleaf.contracts.jobs import JobContext
from codeleaf.contracts.media import MediaRef
from codeleaf.contracts.proctoring import ViolationCounts
from codeleaf.services.exam.application.grading import GradingJob
from codeleaf.services.exam.application.grading_map import GradableQuestionMapper
from codeleaf.services.exam.application.paper_editing import PaperEditor
from codeleaf.services.exam.application.queries import MediaResolver
from codeleaf.services.exam.application.registrations import ExamMediaPolicy
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.application.run_jobs import RunJobHandler
from codeleaf.services.exam.application.violations import LedgerViolationCounter
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.paper import CodingPart, McqPart, Paper, Question
from codeleaf.services.exam.domain.paper import TestCaseSpec as CaseSpec
from codeleaf.services.exam.domain.participant import Participant, Standing
from codeleaf.services.exam.domain.retention import RetentionPolicy
from codeleaf.services.exam.domain.settings import ExamSettings

ROOM = "12345678901"
NOW = datetime(2026, 1, 1, tzinfo=UTC)
MCQ_Q = Question("q1", QuestionType.MCQ, 2.0, mcq=McqPart(("a", "b"), (1,)))
CODE_Q = Question("q2", QuestionType.CODING, 3.0,
                  coding=CodingPart((Language.PYTHON,), (CaseSpec("1", "out:1", is_sample=True),)))


def _exam(*questions: Question) -> Exam:
    return Exam(room_id=ROOM, title="Finals", mentor_id="mentor-1", settings=ExamSettings.create(None),
                paper=Paper(questions=questions))


class _Exams:
    def __init__(self, exam: Exam) -> None:
        self._exam = exam

    def get(self, room_id: str) -> Exam | None:
        return self._exam if room_id == ROOM else None


# SandboxRunner ------------------------------------------------------------------------------
class _SandboxOnly:
    """Implements only ``SandboxRunner``: no ``grade``."""

    def run_code(self, key: Any, language: Language, code: str, stdins: Any) -> list[CaseResult]:
        return [CaseResult(CaseStatus.OK, stdout=f"out:{s}") for s in stdins]

    def outputs_match(self, actual: str, expected: str) -> bool:
        return actual.strip() == expected.strip()

    def expected_outputs(self, key: Any, language: Language, editorial_code: str, inputs: Any) -> list[CaseResult]:
        return [CaseResult(CaseStatus.OK, stdout=f"out:{s}") for s in inputs]


def test_run_jobs_need_only_the_sandbox_role() -> None:
    handler = RunJobHandler(_Exams(_exam(CODE_Q)), _SandboxOnly())
    payload = {"op": "samples", "roomId": ROOM, "questionId": "q2", "language": "python", "code": "x", "stdins": []}
    result = handler.handle(JobContext("j1", "exam.run", payload, "owner", 1))
    assert (result["mode"], result["passed"], result["total"]) == ("samples", 1, 1)


# AnswerGrader + StandingWriter ----------------------------------------------------------------
class _GradeOnly:
    """Implements only ``AnswerGrader``."""

    def grade(self, question: Any, answer: Any, *, datasets: Any = None, options: Any = None) -> GradeResult:
        return GradeResult(question.marks, question.marks, Verdict.ACCEPTED)


class _Standings:
    """Implements only ``StandingWriter``."""

    def __init__(self) -> None:
        self.saved: list[tuple[str, str, Standing]] = []

    def set_standings(self, room_id: str, standings: Mapping[str, Standing]) -> None:
        self.saved += [(room_id, student_id, standing) for student_id, standing in standings.items()]


class _Lookup:
    def get(self, room_id: str, student_id: str) -> Participant | None:
        return Participant(room_id, student_id, "acct", "Asha", "21A1", "cse", "a", NOW)


class _Submissions:
    def __init__(self) -> None:
        self.records: list[Any] = []

    def record_grade(self, room_id: str, student_id: str, question_id: str, question_type: str, answer: Any,
                     graded: Any, *, at: datetime, expire_at: datetime, handed_in_at: datetime | None = None) -> None:
        self.records.append(graded)

    def for_student(self, room_id: str, student_id: str) -> list[Any]:
        return []


class _RoomData:
    def extend_retention(self, room_id: str, expire_at: datetime) -> None:
        pass


def test_grading_needs_only_the_grade_role_and_the_standing_writer() -> None:
    clock, standings, submissions = FrozenClock(), _Standings(), _Submissions()
    job = GradingJob(_Exams(_exam(MCQ_Q)), _Lookup(), standings, submissions, None,   # type: ignore[arg-type]
                     _GradeOnly(), GradableQuestionMapper(None, None), clock,   # type: ignore[arg-type]
                     RetentionKeeper(_RoomData(), RetentionPolicy(3600), clock, touch_interval_seconds=60))
    payload = {"roomId": ROOM, "studentId": "s1", "questionId": "q1", "answer": {"selectedOptions": [1]},
               "dryRun": False}
    body = job.grade(JobContext("j1", "exam.grade", payload, "owner", 1))
    assert body["score"] == 2.0 and body["correct"] is True and body["revealsLeft"] is None
    assert len(submissions.records) == 1 and [(r, s) for r, s, _ in standings.saved] == [(ROOM, "s1")]


# ViolationCounter ----------------------------------------------------------------------------
class _Ledger:
    def __init__(self) -> None:
        self.calls: list[tuple[str, list[str]]] = []

    def counts(self, room_id: str, student_ids: list[str]) -> dict[str, ViolationCounts]:
        self.calls.append((room_id, student_ids))
        return {sid: ViolationCounts(fullscreen_exits=1) for sid in student_ids}


def test_violation_counter_is_empty_without_a_ledger() -> None:
    assert LedgerViolationCounter(lambda: None).counts_for(ROOM, ["s1"]) == {}


def test_violation_counter_skips_the_ledger_for_no_students() -> None:
    ledger = _Ledger()
    assert LedgerViolationCounter(lambda: ledger).counts_for(ROOM, []) == {}
    assert ledger.calls == []


def test_violation_counter_delegates_to_the_ledger() -> None:
    ledger = _Ledger()
    counts = LedgerViolationCounter(lambda: ledger).counts_for(ROOM, ["s1", "s2"])
    assert set(counts) == {"s1", "s2"} and ledger.calls == [(ROOM, ["s1", "s2"])]


# MediaResolver / PaperEditor media check ---------------------------------------------------------
class _Library:
    def __init__(self, known: set[str]) -> None:
        self._known = known

    def describe(self, media_ids: list[str]) -> dict[str, MediaRef]:
        return {m: MediaRef(m, f"/media/{m}", "image/png", m, 1, "exam", ROOM) for m in media_ids if m in self._known}


def _editor(library: Any) -> PaperEditor:
    return PaperEditor(None, None, None, None, FrozenClock(), MediaResolver(lambda: library))   # type: ignore[arg-type]


def _with_media(*ids: str) -> tuple[Question, ...]:
    return (Question("q1", QuestionType.MCQ, 1.0, media_ids=ids, mcq=McqPart(("a", "b"), (0,))),)


def test_unknown_media_is_refused_with_the_ids() -> None:
    with pytest.raises(ValidationFailed) as caught:
        _editor(_Library({"m1"}))._check_media(_with_media("m1", "m2", "m3"))
    assert caught.value.details == {"mediaIds": ["m2", "m3"]}


def test_without_the_media_service_any_id_is_accepted() -> None:
    _editor(None)._check_media(_with_media("m1", "m2"))


def test_media_resolver_describes_questions_and_stays_empty_without_a_library() -> None:
    questions = _with_media("m2", "m1")
    assert list(MediaResolver(lambda: _Library({"m1", "m2"})).describe_questions(questions)) == ["m1", "m2"]
    assert MediaResolver(lambda: None).describe_questions(questions) == {}
    assert MediaResolver(lambda: None).available() is False


# ExamMediaPolicy -------------------------------------------------------------------------------
class _Directory:
    def is_mentor(self, room_id: str, user_id: str) -> bool:
        return user_id == "mentor-1"

    def is_participant_account(self, room_id: str, user_id: str) -> bool:
        return user_id == "student-1"


@pytest.mark.parametrize(("user", "upload", "view"), [
    ("mentor-1", True, True), ("student-1", False, True), ("stranger", False, False)])
def test_media_policy_lets_the_mentor_upload_and_members_view(user: str, upload: bool, view: bool) -> None:
    policy, principal = ExamMediaPolicy(_Directory()), Principal(user, "Name", f"{user}@example.com")
    assert policy.can_upload(principal, ROOM) is upload and policy.can_view(principal, ROOM) is view
