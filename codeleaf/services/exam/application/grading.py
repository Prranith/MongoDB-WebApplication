"""Grading one submission: the ``exam.grade`` job handler.

A graded result updates the one submission record per question and the
student's standing is recomputed from those records (one rule:
:class:`ScorePolicy`). An old submission that is graded late (an operator ran
its failed job again) never replaces an answer handed in after it, and the
work saved since the submission is kept. A revealed hidden case is returned
once and never stored; the reveal budget is refunded when nothing was revealed.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.contracts.assessment import GradeResult, GradingOptions, QuestionType
from codeleaf.contracts.jobs import JobContext, JobRejected
from codeleaf.services.exam.application.grading_map import GradableQuestionMapper, contract_answer
from codeleaf.services.exam.application.payloads import GradeJobPayload, answer_from_payload
from codeleaf.services.exam.application.ports import (
    AnswerGrader,
    ExamReader,
    ParticipantLookup,
    RevealBudgetRepository,
    StandingWriter,
    SubmissionRepository,
)
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.paper import Question
from codeleaf.services.exam.domain.submission import (
    MAX_HIDDEN_REVEALS,
    GradedAttempt,
    ScorePolicy,
    SubmittedAnswer,
)


class GradingJob:
    """Grades a queued submission. Runs even if the exam ended while it waited."""

    def __init__(self, exams: ExamReader, participants: ParticipantLookup, standings: StandingWriter,
                 submissions: SubmissionRepository, reveals: RevealBudgetRepository, grader: AnswerGrader,
                 mapper: GradableQuestionMapper, clock: Clock, retention: RetentionKeeper) -> None:
        self._exams = exams
        self._participants = participants
        self._standings = standings
        self._submissions = submissions
        self._reveals = reveals
        self._grader = grader
        self._mapper = mapper
        self._clock = clock
        self._retention = retention

    def grade(self, job: JobContext) -> dict[str, Any]:
        payload = GradeJobPayload.from_payload(job.payload)
        room_id, student_id, dry_run = payload.room_id, payload.student_id, payload.dry_run
        exam, question = self._target(room_id, student_id, payload.question_id)
        answer = answer_from_payload(payload.answer).checked_for(question)
        result = self._run_grader(exam, question, student_id, answer, dry_run=dry_run)
        attempt = graded_attempt(question, result)
        if not dry_run:
            self._record(exam, student_id, question, answer, attempt, submitted_at=payload.submitted_at)
        return _result_body(question, attempt, result, dry_run=dry_run,
                            reveals_left=self._reveals_left(exam, question, student_id))

    def _target(self, room_id: str, student_id: str, question_id: str) -> tuple[Exam, Question]:
        exam = self._exams.get(room_id)
        if exam is None:
            raise JobRejected("NOT_FOUND", "Exam not found", 404)
        participant = self._participants.get(room_id, student_id)
        if participant is None:
            raise JobRejected("PARTICIPANT_NOT_FOUND", "Student not found in this exam", 404)
        if participant.removed is not None:
            raise JobRejected("PARTICIPANT_REMOVED", "You have been removed from this exam", 403)
        question = exam.paper.find(question_id)
        if question is None:
            raise JobRejected("QUESTION_NOT_FOUND", "Question not found", 404)
        return exam, question

    def _run_grader(self, exam: Exam, question: Question, student_id: str, answer: SubmittedAnswer, *,
                    dry_run: bool) -> GradeResult:
        """Grade, spending one hidden-case reveal when allowed; refunded if nothing was revealed."""
        room_id = exam.room_id
        gradable, datasets = self._mapper.gradable(exam, question)
        reveal = (not dry_run and _reveals_apply(exam, question)
                  and self._reveals.reserve(room_id, student_id, question.id, limit=MAX_HIDDEN_REVEALS,
                                            expire_at=self._retention.expire_at(exam)))
        try:
            result = self._grader.grade(gradable, contract_answer(answer), datasets=datasets,
                                        options=GradingOptions(reveal_first_hidden_failure=bool(reveal)))
        except BaseException:
            if reveal:
                self._reveals.refund(room_id, student_id, question.id)
            raise
        if reveal and result.revealed is None:
            self._reveals.refund(room_id, student_id, question.id)   # nothing shown: give it back
        return result

    def _record(self, exam: Exam, student_id: str, question: Question, answer: SubmittedAnswer,
                attempt: GradedAttempt, *, submitted_at: datetime | None) -> None:
        room_id = exam.room_id
        self._submissions.record_grade(room_id, student_id, question.id, question.type.value, answer, attempt,
                                       at=self._clock.now(), expire_at=self._retention.expire_at(exam),
                                       handed_in_at=submitted_at)
        written = None
        for _ in range(3):   # read again after writing: the student may have handed the exam in meanwhile
            standing = ScorePolicy.standing(self._submissions.for_student(room_id, student_id))
            if standing == written:
                return
            self._standings.set_standings(room_id, {student_id: standing})
            written = standing

    def _reveals_left(self, exam: Exam, question: Question, student_id: str) -> int | None:
        if not _reveals_apply(exam, question):
            return None
        return max(0, MAX_HIDDEN_REVEALS - self._reveals.used(exam.room_id, student_id, question.id))


def _reveals_apply(exam: Exam, question: Question) -> bool:
    return exam.settings.reveal_hidden_failures and question.type is QuestionType.CODING


def graded_attempt(question: Question, result: GradeResult) -> GradedAttempt:
    score = max(0.0, min(float(result.score), float(question.marks)))
    return GradedAttempt(score=score, max_score=float(question.marks), verdict=result.verdict.value,
                         correct=result.correct, passed=result.passed, total=result.total, error=result.error,
                         runtime_ms=result.runtime_ms)


def _result_body(question: Question, attempt: GradedAttempt, result: GradeResult, *, dry_run: bool,
                 reveals_left: int | None) -> dict[str, Any]:
    cases = []
    for case in result.cases:
        entry: dict[str, Any] = {"index": case.index, "passed": case.passed, "hidden": case.hidden,
                                 "verdict": case.verdict.value, "runtimeMs": case.runtime_ms}
        if not case.hidden:   # hidden cases never carry data
            entry.update({"input": case.input, "expectedOutput": case.expected_output,
                          "actualOutput": case.actual_output})
        cases.append(entry)
    revealed = None
    if result.revealed is not None:   # the input of a hidden case is never revealed
        revealed = {"index": result.revealed.index, "expectedOutput": result.revealed.expected_output,
                    "actualOutput": result.revealed.actual_output}
    return {"questionId": question.id, "dryRun": dry_run, "score": attempt.score, "maxScore": attempt.max_score,
            "verdict": attempt.verdict, "correct": attempt.correct, "passed": attempt.passed, "total": attempt.total,
            "error": attempt.error, "runtimeMs": attempt.runtime_ms, "cases": cases, "revealed": revealed,
            "revealsLeft": reveals_left}
