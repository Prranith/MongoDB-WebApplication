"""A student's own participation: joining (or rejoining), finishing, withdrawing.

The roster lives in :mod:`.roster`; the mentor's and proctoring's say over who
stays in :mod:`.moderation`.
"""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict, Forbidden
from codeleaf.common.ids import short_hex
from codeleaf.common.security import Principal
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.ports import ParticipantLookup, ParticipantStore, SeatLedger
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.application.settlement import ChoiceSettlement
from codeleaf.services.exam.domain.errors import ExamFull, ParticipantNotFound, ParticipantRemoved
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.participant import AdmissionKind, AdmissionPolicy, JoinForm, Participant, Removal

_JOIN_ATTEMPTS = 3


@dataclass(frozen=True)
class JoinResult:
    exam: Exam
    participant: Participant
    rejoined: bool


class Participation:
    """Admission (with atomic seat accounting) and the student's own exits."""

    def __init__(self, lookup: ParticipantLookup, store: ParticipantStore, seats: SeatLedger, access: ExamAccess,
                 clock: Clock, retention: RetentionKeeper, settlement: ChoiceSettlement, *, capacity: int) -> None:
        self._lookup = lookup
        self._store = store
        self._seats = seats
        self._access = access
        self._clock = clock
        self._retention = retention
        self._settlement = settlement
        self._capacity = capacity

    def join(self, room_id: str, principal: Principal, form: JoinForm) -> JoinResult:
        exam = self._access.exam(room_id)
        if exam.is_mentor(principal.user_id):
            raise Forbidden("The mentor cannot join their own exam as a student", code="MENTOR_CANNOT_JOIN")
        for _ in range(_JOIN_ATTEMPTS):
            matches = self._lookup.matching(exam.room_id, roll_no=form.roll_no, account_id=principal.user_id)
            admission = AdmissionPolicy.decide(form, principal.user_id, matches,
                                               locked=exam.closed_to_new_students)
            if admission.kind is AdmissionKind.REJOIN:
                existing = admission.participant
                self._store.update_profile(exam.room_id, existing.student_id, name=form.name,
                                           branch=form.branch, section=form.section)
                return JoinResult(exam, self._lookup.get(exam.room_id, existing.student_id), True)
            # A new seat, claimed atomically so concurrent joins cannot exceed capacity.
            if not self._seats.claim_seat(exam.room_id, self._capacity):
                raise ExamFull(self._capacity)
            participant = Participant(exam.room_id, short_hex(12), principal.user_id, form.name, form.roll_no,
                                      form.branch, form.section, self._clock.now())
            if self._store.insert(participant, expire_at=self._retention.expire_at(exam)):
                return JoinResult(exam, participant, False)
            # Lost a race for this account or roll number: give the seat back and decide again.
            self._seats.release_seat(exam.room_id)
        raise Conflict("Please try joining again")

    def finish(self, room_id: str, principal: Principal, student_id: str) -> Participant:
        """Submit the whole exam (idempotent)."""
        exam, participant = self._own(room_id, principal, student_id)
        if participant.removed is not None:
            raise ParticipantRemoved(participant.removed.reason, participant.removed.by)
        self._store.mark_finished(exam.room_id, student_id, self._clock.now())
        self._settlement.settle_student(exam, student_id)
        return self._lookup.get(exam.room_id, student_id)

    def withdraw(self, room_id: str, principal: Principal, student_id: str, reason: str) -> Participant:
        """The student leaves for good (e.g. their browser reports a proctoring limit)."""
        exam, participant = self._own(room_id, principal, student_id)
        if participant.removed is None:
            removal = Removal((reason or "Withdrew from the exam").strip()[:200], self._clock.now(), False, "self")
            self._store.remove(exam.room_id, student_id, removal, finish=True)
        return self._lookup.get(exam.room_id, student_id)

    def _own(self, room_id: str, principal: Principal, student_id: str) -> tuple[Exam, Participant]:
        exam, participant = self._access.as_participant(room_id, principal, active=False)
        if participant.student_id != student_id:
            raise ParticipantNotFound()
        return exam, participant
