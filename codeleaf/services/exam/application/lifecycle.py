"""Lifecycle use cases: start, end, lock, and the due transitions applied on every read."""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.clock import Clock, utc_from_timestamp
from codeleaf.common.events import EventBus
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ExamEnded, ExamStarted
from codeleaf.services.exam.application.ports import ExamReader, ExamTransitions
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.application.settlement import ChoiceSettlement
from codeleaf.services.exam.application.timer import ExamTimer
from codeleaf.services.exam.domain.errors import ExamNotFound
from codeleaf.services.exam.domain.exam import Exam, StartKind
from codeleaf.services.exam.domain.lifecycle import ExamStatus, Lifecycle, LifecycleEvent, Operation
from codeleaf.services.exam.domain.schedule import SchedulePolicy


@dataclass(frozen=True)
class StartResult:
    exam: Exam
    already_live: bool


@dataclass(frozen=True)
class EndResult:
    exam: Exam
    already_ended: bool


class ExamLifecycle:
    """Owns the exam's state machine: every transition and the reads that apply due ones."""

    def __init__(self, exams: ExamReader, transitions: ExamTransitions, clock: Clock, events: EventBus,
                 timer: ExamTimer, retention: RetentionKeeper, settlement: ChoiceSettlement) -> None:
        self._exams = exams
        self._transitions = transitions
        self._clock = clock
        self._events = events
        self._timer = timer
        self._retention = retention
        self._settlement = settlement

    def _now(self):
        return utc_from_timestamp(int(self._clock.timestamp()))

    # Reads ----------------------------------------------------------------
    def current(self, room_id: str) -> Exam:
        """The exam with any due transition applied (a due confirmed schedule
        starts it; an expired timer ends it, exactly once across instances)."""
        exam = self._load(room_id)
        now = self._clock.now()
        if exam.auto_start_due(now):
            started_at = exam.confirmed_schedule.start_at
            if self._transitions.start(room_id, started_at=started_at, auto=True, clear_schedule=False,
                                       from_statuses=Lifecycle.sources(LifecycleEvent.AUTO_START)):
                schedule = exam.confirmed_schedule
                self._events.publish(ExamStarted(room_id=room_id, mentor_id=exam.mentor_id, started_at=started_at,
                                                 tz_offset_minutes=schedule.tz_offset_minutes,
                                                 tz_label=schedule.tz_label))
            exam = self._load(room_id)
        if exam.timer_expired(now):
            ended_at = exam.timer_end_time()
            if self._transitions.end(room_id, ended_at=ended_at, reason="timer",
                                     settle_at=self._settlement.again_at(),
                                     from_statuses=Lifecycle.sources(LifecycleEvent.TIMER_END)):
                self._settlement.settle_ended(self._load(room_id))   # before anyone is told: the e-mail has the scores
                self._events.publish(ExamEnded(room_id=room_id, mentor_id=exam.mentor_id, ended_at=ended_at,
                                               reason="timer"))
            exam = self._load(room_id)
        if exam.status is ExamStatus.ENDED:
            self._settlement.recheck(exam)
        self._retention.touch(exam)
        return exam

    def _load(self, room_id: str) -> Exam:
        exam = self._exams.get(room_id)
        if exam is None:
            raise ExamNotFound()
        return exam

    # Mentor commands ------------------------------------------------------
    def start(self, room_id: str, principal: Principal, *, override_schedule: bool = False,
              tz_offset_minutes: int = 0, tz_label: str = "UTC") -> StartResult:
        exam = self.current(room_id).require_mentor(principal.user_id)
        plan = exam.plan_start(self._now(), override_schedule=override_schedule)
        if plan.kind is StartKind.ALREADY_LIVE:
            return StartResult(exam, already_live=True)
        won = self._transitions.start(room_id, started_at=plan.started_at, auto=False,
                                      clear_schedule=plan.clear_schedule,
                                      from_statuses=Lifecycle.sources(LifecycleEvent.START))
        exam = self._load(room_id)
        if won:
            self._events.publish(ExamStarted(room_id=room_id, mentor_id=exam.mentor_id, started_at=plan.started_at,
                                             tz_offset_minutes=SchedulePolicy.tz_offset(tz_offset_minutes),
                                             tz_label=SchedulePolicy.tz_label(tz_label)))
            self._timer.sync(exam)
            self._retention.touch(exam, force=True)
        return StartResult(exam, already_live=not won)

    def end(self, room_id: str, principal: Principal) -> EndResult:
        self.current(room_id).require_mentor(principal.user_id)
        return self._end(room_id, LifecycleEvent.END, "manual")

    def force_end(self, room_id: str) -> EndResult:
        self.current(room_id)
        return self._end(room_id, LifecycleEvent.FORCE_END, "admin")

    def _end(self, room_id: str, event: LifecycleEvent, reason: str) -> EndResult:
        exam = self._load(room_id)
        if exam.status is ExamStatus.ENDED:
            return EndResult(exam, already_ended=True)
        ended_at = self._now()
        won = self._transitions.end(room_id, ended_at=ended_at, reason=reason, settle_at=self._settlement.again_at(),
                                    from_statuses=Lifecycle.sources(event))
        if won:
            self._settlement.settle_ended(self._load(room_id))
            self._events.publish(ExamEnded(room_id=room_id, mentor_id=exam.mentor_id, ended_at=ended_at,
                                           reason=reason))
        return EndResult(self._load(room_id), already_ended=not won)

    def set_locked(self, room_id: str, principal: Principal, locked: bool) -> Exam:
        exam = self.current(room_id).require_mentor(principal.user_id)
        exam.require(Operation.LOCK)
        if not self._transitions.set_locked(room_id, locked, allowed_statuses=Lifecycle.permitted(Operation.LOCK)):
            self._load(room_id).require(Operation.LOCK)
        return self._load(room_id)
