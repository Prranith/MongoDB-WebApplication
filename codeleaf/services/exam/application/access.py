"""Who the caller is to an exam: the one place access rules are checked."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

from codeleaf.common.security import Principal
from codeleaf.services.exam.application.lifecycle import ExamLifecycle
from codeleaf.services.exam.application.ports import ParticipantLookup
from codeleaf.services.exam.domain.errors import NotParticipant, ParticipantNotFound
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import Operation
from codeleaf.services.exam.domain.participant import Participant, is_student_id


class Role(str, Enum):
    MENTOR = "mentor"
    PARTICIPANT = "participant"
    GUEST = "guest"           # signed in, not (yet) in this exam


@dataclass(frozen=True)
class Viewer:
    exam: Exam
    role: Role
    participant: Participant | None = None

    @property
    def is_mentor(self) -> bool:
        return self.role is Role.MENTOR


class ExamAccess:
    """Resolves the caller's role in an exam and enforces it."""

    def __init__(self, lifecycle: ExamLifecycle, participants: ParticipantLookup) -> None:
        self._lifecycle = lifecycle
        self._participants = participants

    def exam(self, room_id: str) -> Exam:
        return self._lifecycle.current(room_id)

    def viewer(self, room_id: str, principal: Principal) -> Viewer:
        exam = self.exam(room_id)
        if exam.is_mentor(principal.user_id):
            return Viewer(exam, Role.MENTOR)
        participant = self._participants.by_account(exam.room_id, principal.user_id)
        return Viewer(exam, Role.PARTICIPANT if participant else Role.GUEST, participant)

    def as_mentor(self, room_id: str, principal: Principal) -> Exam:
        return self.exam(room_id).require_mentor(principal.user_id)

    def as_participant(self, room_id: str, principal: Principal, *, active: bool = True) -> tuple[Exam, Participant]:
        """The caller's own participant record. ``active``: not removed and not finished."""
        exam = self.exam(room_id)
        participant = self._participants.by_account(exam.room_id, principal.user_id)
        if participant is None:
            raise NotParticipant()
        if active:
            participant.require_active()
        return exam, participant

    def as_mentor_or_participant(self, room_id: str, principal: Principal) -> Viewer:
        viewer = self.viewer(room_id, principal)
        if viewer.role is Role.GUEST:
            raise NotParticipant()
        return viewer

    def as_worker(self, room_id: str, principal: Principal, operation: Operation) -> Viewer:
        """The mentor at any time; a student only while active and while ``operation`` is allowed (runs, queries)."""
        viewer = self.as_mentor_or_participant(room_id, principal)
        if not viewer.is_mentor:
            viewer.participant.require_active()
            viewer.exam.require(operation)
        return viewer

    def student(self, exam: Exam, student_id: str) -> Participant:
        participant = self._participants.get(exam.room_id, student_id) if is_student_id(student_id) else None
        if participant is None:
            raise ParticipantNotFound()
        return participant

    def own_or_mentor(self, room_id: str, principal: Principal, student_id: str) -> tuple[Viewer, Participant]:
        """A student record readable by the mentor or by the student's own account."""
        viewer = self.viewer(room_id, principal)
        participant = self.student(viewer.exam, student_id)
        if not viewer.is_mentor and participant.account_id != principal.user_id:
            raise ParticipantNotFound()
        return viewer, participant
