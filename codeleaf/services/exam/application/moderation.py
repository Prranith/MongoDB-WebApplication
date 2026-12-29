"""Who stays in the exam: the mentor removes and reinstates; a proctoring limit removes."""

from __future__ import annotations

from codeleaf.common.clock import Clock
from codeleaf.common.events import EventBus
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ParticipantReinstated, ViolationLimitReached
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.ports import ParticipantLookup, ParticipantStore, SubmissionRepository
from codeleaf.services.exam.application.settlement import ChoiceSettlement
from codeleaf.services.exam.domain.errors import ParticipantRemoved
from codeleaf.services.exam.domain.participant import REMOVED_BY_ADMIN, REMOVED_BY_MENTOR, Participant, Removal
from codeleaf.services.exam.domain.submission import ScorePolicy


class Moderation:
    """Removal and reinstatement of a student, by the mentor or by the proctoring service.

    Reinstating only announces ``ParticipantReinstated``; the proctoring service
    observes it and clears the student's counts (Observer), so exam never
    commands proctoring directly.
    """

    def __init__(self, lookup: ParticipantLookup, store: ParticipantStore, submissions: SubmissionRepository,
                 access: ExamAccess, clock: Clock, events: EventBus, settlement: ChoiceSettlement) -> None:
        self._lookup = lookup
        self._store = store
        self._submissions = submissions
        self._access = access
        self._clock = clock
        self._events = events
        self._settlement = settlement

    # Mentor ----------------------------------------------------------------------
    def remove(self, room_id: str, principal: Principal, student_id: str, *, keep_score: bool) -> None:
        exam = self._access.as_mentor(room_id, principal)
        self._access.student(exam, student_id)
        removal = Removal(REMOVED_BY_MENTOR, self._clock.now(), keep_score, "mentor")
        self._store.remove(exam.room_id, student_id, removal, finish=False)

    def reinstate(self, room_id: str, principal: Principal, student_id: str) -> Participant:
        exam = self._access.as_mentor(room_id, principal)
        self._access.student(exam, student_id)
        standing = ScorePolicy.standing(self._submissions.for_student(exam.room_id, student_id))
        self._store.reinstate(exam.room_id, student_id, standing)
        self._events.publish(ParticipantReinstated(room_id=exam.room_id, student_id=student_id))
        return self._lookup.get(exam.room_id, student_id)

    # Administrator -----------------------------------------------------------------
    def expel(self, room_id: str, student_id: str, *, reason: str, keep_score: bool) -> Participant:
        """An administrator removes a student; the reason is shown to them."""
        exam = self._access.exam(room_id)
        self._access.student(exam, student_id)
        removal = Removal(reason or REMOVED_BY_ADMIN, self._clock.now(), keep_score, "admin")
        self._store.remove(exam.room_id, student_id, removal, finish=False)
        return self._lookup.get(exam.room_id, student_id)

    def submit_for(self, room_id: str, student_id: str) -> Participant:
        """Submit the exam on a student's behalf, with the answers saved so far (idempotent)."""
        exam = self._access.exam(room_id)
        participant = self._access.student(exam, student_id)
        if participant.removed is not None:
            raise ParticipantRemoved(participant.removed.reason, participant.removed.by)
        self._store.mark_finished(exam.room_id, student_id, self._clock.now())
        self._settlement.settle_student(exam, student_id)
        return self._lookup.get(exam.room_id, student_id)

    # Reactions --------------------------------------------------------------------
    def on_violation_limit(self, event: ViolationLimitReached) -> None:
        participant = self._lookup.get(event.room_id, event.student_id)
        if participant is None or participant.removed is not None:
            return
        removal = Removal(event.reason or "Proctoring limit reached", self._clock.now(), False, "proctoring")
        self._store.remove(event.room_id, event.student_id, removal, finish=True)
