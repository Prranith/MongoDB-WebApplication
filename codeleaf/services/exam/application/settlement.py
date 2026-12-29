"""Grades the multiple-choice answers a student saved, and settles the scores of an exam that has ended.

A multiple-choice question has no submit button: the chosen option is saved as
a draft while the exam runs. It counts when the student hands the exam in (or
an administrator does it for them) and when the exam ends. Not earlier: a
score that moves with every click would tell the student the right option.
Code and queries are submitted one by one, so their drafts are left alone.

Settling starts from what is stored every time: each choice is graded with the
paper as it is now (the mentor may have corrected a key since the student
handed in) and each score is the sum of the records. So settling again repairs
whatever an earlier attempt left undone. Ending the exam books that second
time on the exam document. An exam without the booking ended before it
existed: its results are final and are never touched.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import replace
from datetime import datetime, timedelta

from codeleaf.common.clock import Clock, utc_from_timestamp
from codeleaf.common.logging import get_logger
from codeleaf.contracts.assessment import GradingOptions, QuestionType
from codeleaf.services.exam.application.grading import graded_attempt
from codeleaf.services.exam.application.grading_map import GradableQuestionMapper, contract_answer
from codeleaf.services.exam.application.ports import (
    AnswerGrader,
    SettlementBookings,
    StandingWriter,
    SubmissionRepository,
)
from codeleaf.services.exam.domain.exam import GRACE_SECONDS, Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.domain.participant import Standing
from codeleaf.services.exam.domain.submission import ScorePolicy, SubmissionRecord

log = get_logger(__name__)

#: A request runs for at most 60 s: by then the one that ended the exam has finished or was stopped, and so has
#: every save that was let in before the end.
SETTLE_AGAIN_AFTER = timedelta(seconds=90)
#: How often to look whether a submission was graded in the meantime.
MAX_PASSES = 3


class ChoiceSettlement:
    """Turns saved choices into graded answers and scores. Idempotent."""

    def __init__(self, submissions: SubmissionRepository, standings: StandingWriter, bookings: SettlementBookings,
                 grader: AnswerGrader, mapper: GradableQuestionMapper, clock: Clock) -> None:
        self._submissions = submissions
        self._standings = standings
        self._bookings = bookings
        self._grader = grader
        self._mapper = mapper
        self._clock = clock

    def again_at(self) -> datetime:
        """When an exam that ends now is settled for the second time (whole seconds: compared in the database)."""
        return utc_from_timestamp(int(self._clock.timestamp())) + SETTLE_AGAIN_AFTER

    def settle_student(self, exam: Exam, student_id: str) -> None:
        """A student who hands in while the exam runs; its end settles everyone."""
        if exam.status is ExamStatus.LIVE:
            now = self._clock.now()
            self._settle(exam, lambda: self._submissions.for_student(exam.room_id, student_id),
                         now.replace(microsecond=now.microsecond // 1000 * 1000))   # as the database keeps it

    def settle_ended(self, exam: Exam) -> bool:
        """Every student of an ended exam. Never raises: the booked second time makes up for a failure."""
        try:
            self._settle(exam, lambda: self._submissions.outcomes(exam.room_id), _closed_at(exam))
            return True
        except Exception:  # noqa: BLE001 - ending the exam and reading it must work whatever happens here
            log.warning("exam_not_settled", room_id=exam.room_id, exc_info=True)
            return False

    def recheck(self, exam: Exam) -> None:
        """Settle an ended exam again when that is due: one instance does it, and once more if that one fails."""
        due, again = exam.settle_at, self.again_at()
        if due is None or self._clock.now() < due:
            return
        try:
            if self._bookings.rebook(exam.room_id, due, again) and self.settle_ended(exam):
                self._bookings.rebook(exam.room_id, again, None)
        except Exception:  # noqa: BLE001 - reading the exam must work whatever happens here
            log.warning("exam_settlement_not_booked", room_id=exam.room_id, exc_info=True)

    def _settle(self, exam: Exam, read: Callable[[], list[SubmissionRecord]], at: datetime) -> None:
        written: dict[str, Standing] = {}
        for _ in range(MAX_PASSES):   # read again after writing: a queued submission may have been graded in between
            changed, records = [], []
            for stored in read():
                record = self._graded(exam, stored, at)
                records.append(record)
                if record is not stored:
                    changed.append(record)
            if changed:
                self._submissions.record_choices(changed)
            due = {sid: s for sid, s in _standings(records).items() if written.get(sid) != s}
            if due:
                self._standings.set_standings(exam.room_id, due)
                written.update(due)
            if not changed and not due:
                return

    def _graded(self, exam: Exam, record: SubmissionRecord, at: datetime) -> SubmissionRecord:
        """The record with its saved choice graded; the same object when nothing changes."""
        if record.question_type != QuestionType.MCQ.value:
            return record
        question = exam.paper.find(record.question_id)
        if question is None or question.type is not QuestionType.MCQ or not record.answer.selected_options:
            graded = submitted_at = None   # no longer on the paper, or every option was cleared: not answered
        else:
            gradable, _ = self._mapper.gradable(exam, question)
            result = self._grader.grade(gradable, contract_answer(record.answer), datasets=None,
                                        options=GradingOptions())
            graded = graded_attempt(question, result)
            submitted_at = at if record.graded is None or record.has_ungraded_draft else record.submitted_at
        if (graded, submitted_at) == (record.graded, record.submitted_at):
            return record
        return replace(record, graded=graded, submitted_at=submitted_at)


def _closed_at(exam: Exam) -> datetime:
    """When the last answer can have been saved. The same for everyone and every time, as equal scores rank by it.

    A timer's recorded end lies the grace period before the exam closes; the mentor's is cut to the second.
    """
    return exam.ended_at + timedelta(seconds=GRACE_SECONDS if exam.end_reason == "timer" else 1)


def _standings(records: Iterable[SubmissionRecord]) -> dict[str, Standing]:
    by_student: dict[str, list[SubmissionRecord]] = defaultdict(list)
    for record in records:
        by_student[record.student_id].append(record)
    return {student_id: ScorePolicy.standing(own) for student_id, own in by_student.items()}
