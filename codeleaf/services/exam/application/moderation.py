"""Who stays in the exam: the mentor removes and reinstates; a proctoring limit removes."""

from __future__ import annotations

from codeleaf.common.clock import Clock
from codeleaf.common.events import EventBus
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ParticipantReinstated, ViolationLimitReached
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.ports import ParticipantLookup, ParticipantStore, SubmissionRepository
from codeleaf.services.exam.domain.participant import REMOVED_BY_MENTOR, Participant, Removal
from codeleaf.services.exam.domain.submission import ScorePolicy


class Moderation:
    """Removal and reinstatement of a student, by the mentor or by the proctoring service.

    Reinstating only announces ``ParticipantReinstated``; the proctoring service
    observes it and clears the student's counts (Observer), so exam never
    commands proctoring directly.
    """

    def __init__(self, lookup: ParticipantLookup, store: ParticipantStore, submissions: SubmissionRepository,
                 access: ExamAccess, clock: Clock, events: EventBus) -> None:
        self._lookup = lookup
        self._store = store
        self._submissions = submissions
        self._access = access
        self._clock = clock
        self._events = events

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

    # Reactions --------------------------------------------------------------------
    def on_violation_limit(self, event: ViolationLimitReached) -> None:
        participant = self._lookup.get(event.room_id, event.student_id)
        if participant is None or participant.removed is not None:
            return
        removal = Removal(event.reason or "Proctoring limit reached", self._clock.now(), False, "proctoring")
        self._store.remove(event.room_id, event.student_id, removal, finish=True)
