"""Answer submission: autosave inline, grading through the job queue.

A multiple-choice answer is only ever saved: its mark (even a dry run's) would
tell a student who is still writing which option is right. It is graded by
:class:`~.settlement.ChoiceSettlement` when the exam is handed in or ends, and
the student sees the mark once the exam has ended.
The question's type and marks always come from the stored paper, never from
the client. The ``exam.grade`` job is handled by :class:`~.grading.GradingJob`.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from codeleaf.common.clock import Clock
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.security import Principal
from codeleaf.contracts.assessment import QuestionType
from codeleaf.contracts.jobs import JobQueue, JobSpec, JobView, Priority
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.payloads import GradeJobPayload, answer_to_payload
from codeleaf.services.exam.application.ports import SubmissionRepository
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.domain.lifecycle import ExamStatus, Operation
from codeleaf.services.exam.domain.submission import SubmissionRecord, SubmittedAnswer

GRADE_JOB = "exam.grade"


@dataclass(frozen=True)
class SubmitCommand:
    question_id: str
    answer: SubmittedAnswer
    autosave: bool = False
    dry_run: bool = False
    submission_key: str = ""


@dataclass(frozen=True)
class AutosaveResult:
    question_id: str
    score: float
    max_score: float


class Submissions:
    """Accepts a student's answer: saves a draft inline or queues it for grading."""

    def __init__(self, submissions: SubmissionRepository, access: ExamAccess, jobs: JobQueue, clock: Clock,
                 retention: RetentionKeeper, *, wait_seconds: float) -> None:
        self._submissions = submissions
        self._access = access
        self._jobs = jobs
        self._clock = clock
        self._retention = retention
        self._wait = wait_seconds

    # HTTP side -----------------------------------------------------------------
    def submit(self, room_id: str, principal: Principal, command: SubmitCommand) -> AutosaveResult | JobView:
        exam, participant = self._access.as_participant(room_id, principal)
        exam.require(Operation.SUBMIT)
        question = exam.paper.question(command.question_id)
        answer = command.answer.checked_for(question)
        choice = question.type is QuestionType.MCQ
        if choice and command.dry_run:
            raise ValidationFailed("A multiple-choice answer cannot be tried out")
        if command.autosave or choice:
            self._submissions.save_draft(exam.room_id, participant.student_id, question.id, question.type.value,
                                         answer, at=self._clock.now(), expire_at=self._retention.expire_at(exam))
            previous = None if choice else self._submissions.get(exam.room_id, participant.student_id, question.id)
            score = previous.graded.score if previous and previous.graded else 0.0
            return AutosaveResult(question.id, score, question.marks)
        scope = f"{exam.room_id}|{participant.student_id}"
        spec = JobSpec(
            kind=GRADE_JOB,
            payload=GradeJobPayload(exam.room_id, participant.student_id, question.id, answer_to_payload(answer),
                                    command.dry_run, self._clock.now()).to_payload(),
            owner=principal.subject,
            priority=Priority.INTERACTIVE if command.dry_run else Priority.BACKGROUND,
            serial_key=scope,
            supersede_scope=None if command.dry_run else f"{scope}|{question.id}",
            dedupe_key=f"{GRADE_JOB}:{scope}:{command.submission_key}" if command.submission_key else None,
            meta={"roomId": exam.room_id, "studentId": participant.student_id, "questionId": question.id,
                  "type": question.type.value, "dryRun": command.dry_run, "language": answer.language},
        )
        return self._jobs.submit(spec, wait_seconds=self._wait)

    def history(self, room_id: str, principal: Principal, student_id: str) -> list[SubmissionRecord]:
        viewer, participant = self._access.own_or_mentor(room_id, principal, student_id)
        records = self._submissions.for_student(viewer.exam.room_id, participant.student_id)
        if viewer.is_mentor or viewer.exam.status is ExamStatus.ENDED:
            return records
        return [replace(r, graded=None, submitted_at=None) if r.question_type == QuestionType.MCQ.value else r
                for r in records]
