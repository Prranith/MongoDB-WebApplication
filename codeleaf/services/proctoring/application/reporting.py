"""Use case: a student's browser reports a violation."""

from __future__ import annotations

from collections.abc import Mapping

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict, Forbidden, NotFound
from codeleaf.common.events import EventBus
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ViolationLimitReached
from codeleaf.contracts.exam import ExamDirectory, ProctoringPolicy
from codeleaf.services.proctoring.application.ports import ViolationTally
from codeleaf.services.proctoring.domain.model import (
    RULES,
    STRICT_TYPES,
    Assessment,
    Ledger,
    ReportOutcome,
    ViolationRule,
    ViolationType,
    assess,
)


class ViolationReporter:
    def __init__(self, exams: ExamDirectory, store: ViolationTally, events: EventBus, clock: Clock, *,
                 duplicate_window_seconds: float,
                 rules: Mapping[ViolationType, ViolationRule] = RULES) -> None:
        self._exams = exams
        self._store = store
        self._events = events
        self._clock = clock
        self._window = duplicate_window_seconds
        self._rules = rules

    def report(self, principal: Principal, room_id: str, student_id: str, violation: ViolationType) -> ReportOutcome:
        policy = self._authorize(principal, room_id, student_id)
        self._check_kind(policy, violation)
        # Every report is counted (the browser reports only the kinds the room
        # enforces), and only the reported kind's count can block.
        counted = self._store.count_once(room_id, student_id, violation, now=self._clock.now(),
                                         window_seconds=self._window)
        ledger = self._store.get(room_id, student_id) or Ledger.empty(student_id)
        assessment = assess(ledger, policy, self._rules, reported=violation)
        self._announce_breaches(room_id, student_id, assessment)
        return ReportOutcome(counted=counted, ledger=ledger, assessment=assessment, reported=violation)

    @staticmethod
    def _check_kind(policy: ProctoringPolicy, violation: ViolationType) -> None:
        if violation in STRICT_TYPES and not policy.strict:
            raise Conflict("This exam does not use strict proctoring", code="NOT_ENFORCED")

    def _authorize(self, principal: Principal, room_id: str, student_id: str) -> ProctoringPolicy:
        summary = self._exams.summary(room_id)
        participant = self._exams.participant(room_id, student_id) if summary else None
        if summary is None or participant is None:
            raise NotFound("Exam participant not found")
        if participant.account_id != principal.user_id:
            raise Forbidden("You can only report your own exam session")
        if participant.kicked:
            raise Forbidden("You have been removed from this exam", code="PARTICIPANT_REMOVED")
        if participant.finished:
            raise Forbidden("You have already finished this exam", code="PARTICIPANT_FINISHED")
        if summary.status != "live":
            raise Conflict("The exam is not running", code="EXAM_NOT_LIVE")
        policy = self._exams.proctoring_policy(room_id)
        if policy is None:
            raise NotFound("Exam participant not found")
        return policy

    def _announce_breaches(self, room_id: str, student_id: str, assessment: Assessment) -> None:
        # The flag flip is atomic, so concurrent or repeated reports at the
        # limit announce each breach exactly once.
        for breach in assessment.breaches:
            if self._store.claim_limit_report(room_id, student_id, breach.type):
                self._events.publish(ViolationLimitReached(
                    room_id=room_id, student_id=student_id, violation_type=breach.type.value,
                    reason=breach.reason, occurred_at=self._clock.now()))
