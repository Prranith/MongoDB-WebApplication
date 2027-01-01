"""``contracts.exam.ExamDirectory``: what other services may read about an exam (Adapter)."""

from __future__ import annotations

from codeleaf.contracts.exam import ExamResults, ExamSummary, ParticipantRef, ProctoringPolicy, ResultRow
from codeleaf.contracts.room_ids import normalize
from codeleaf.services.exam.application.lifecycle import ExamLifecycle
from codeleaf.services.exam.application.ports import ExamReader, ParticipantLookup, ViolationCounter
from codeleaf.services.exam.application.results import Standings
from codeleaf.services.exam.application.summaries import summary_of
from codeleaf.services.exam.domain.errors import ExamNotFound
from codeleaf.services.exam.domain.exam import Exam


class ExamDirectoryAdapter:
    """``contracts.exam.ExamDirectory``: read access for proctoring, notification, media."""

    def __init__(self, exams: ExamReader, participants: ParticipantLookup, lifecycle: ExamLifecycle,
                 standings: Standings, violations: ViolationCounter) -> None:
        self._exams = exams
        self._participants = participants
        self._lifecycle = lifecycle
        self._standings = standings
        self._violations = violations

    def _exam(self, room_id: str) -> Exam | None:
        try:
            return self._lifecycle.current(normalize(room_id))
        except ExamNotFound:
            return None

    def summary(self, room_id: str) -> ExamSummary | None:
        exam = self._exam(room_id)
        return summary_of(exam) if exam else None

    def proctoring_policy(self, room_id: str) -> ProctoringPolicy | None:
        exam = self._exam(room_id)
        if exam is None:
            return None
        s = exam.settings
        return ProctoringPolicy(s.fullscreen_required, s.block_copy_paste, s.max_fullscreen_exits,
                                s.max_copy_paste_attempts, strict=s.strict_proctoring)

    def participant(self, room_id: str, student_id: str) -> ParticipantRef | None:
        p = self._participants.get(normalize(room_id), student_id)
        if p is None:
            return None
        return ParticipantRef(p.student_id, p.account_id, p.name, p.roll_no, p.finished, p.removed is not None)

    def is_mentor(self, room_id: str, user_id: str) -> bool:
        exam = self._exams.get(normalize(room_id))
        return exam is not None and exam.is_mentor(user_id)

    def is_participant_account(self, room_id: str, user_id: str) -> bool:
        return bool(user_id) and self._participants.by_account(normalize(room_id), user_id) is not None

    def results(self, room_id: str) -> ExamResults | None:
        exam = self._exam(room_id)
        if exam is None:
            return None
        ranked = self._standings.fresh(exam.room_id)
        counts = self._violations.counts_for(exam.room_id, [r.participant.student_id for r in ranked])
        rows = []
        for r in ranked:
            p, violations = r.participant, counts.get(r.participant.student_id)
            rows.append(ResultRow(
                rank=r.rank, student_id=p.student_id, name=p.name, roll_no=p.roll_no, branch=p.branch,
                section=p.section, score=r.score, answered=p.standing.answered, correct=p.standing.correct,
                finished=p.finished, removed_reason=p.removed.reason if p.removed else "",
                fullscreen_exits=violations.fullscreen_exits if violations else 0,
                copy_paste_attempts=violations.copy_paste_attempts if violations else 0))
        return ExamResults(summary_of(exam), exam.paper.max_score, len(exam.paper.questions), rows)
