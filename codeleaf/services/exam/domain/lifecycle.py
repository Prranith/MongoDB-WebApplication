"""The exam lifecycle as an explicit state machine.

``waiting -> live -> ended``. Every status change is an :class:`LifecycleEvent`
looked up in one transition table, and every status-dependent operation is
checked against one permission table, so the rules live in exactly one place.
Persistence applies a transition with a conditional update on the source
statuses (:meth:`Lifecycle.sources`), which makes each transition happen
exactly once even when several instances race.
"""

from __future__ import annotations

from enum import Enum

from codeleaf.services.exam.domain.errors import ExamAlreadyStartedError, ExamEndedError, ExamNotLiveError


class ExamStatus(str, Enum):
    WAITING = "waiting"
    LIVE = "live"
    ENDED = "ended"


class LifecycleEvent(str, Enum):
    START = "start"              # mentor starts now
    AUTO_START = "auto_start"    # a confirmed schedule fell due
    END = "end"                  # mentor ends
    TIMER_END = "timer_end"      # time limit (plus grace) is over
    FORCE_END = "force_end"      # an operator ends it from the admin console


class Operation(str, Enum):
    EDIT_SETTINGS = "edit_settings"
    EDIT_PAPER = "edit_paper"
    EDIT_DATASETS = "edit_datasets"
    DELETE_DATASET = "delete_dataset"
    SCHEDULE = "schedule"
    DISCARD = "discard"
    LOCK = "lock"
    SUBMIT = "submit"
    RUN = "run"
    QUERY = "query"


_W, _L, _E = ExamStatus.WAITING, ExamStatus.LIVE, ExamStatus.ENDED

_TRANSITIONS: dict[tuple[ExamStatus, LifecycleEvent], ExamStatus] = {
    (_W, LifecycleEvent.START): _L,
    (_W, LifecycleEvent.AUTO_START): _L,
    (_W, LifecycleEvent.END): _E,
    (_L, LifecycleEvent.END): _E,
    (_L, LifecycleEvent.TIMER_END): _E,
    (_W, LifecycleEvent.FORCE_END): _E,
    (_L, LifecycleEvent.FORCE_END): _E,
}

_PERMITTED: dict[Operation, frozenset[ExamStatus]] = {
    Operation.EDIT_SETTINGS: frozenset({_W, _L}),
    Operation.EDIT_PAPER: frozenset({_W, _L}),
    Operation.EDIT_DATASETS: frozenset({_W, _L}),
    Operation.DELETE_DATASET: frozenset({_W, _L, _E}),   # the mentor may tidy up after the exam too
    Operation.SCHEDULE: frozenset({_W}),
    Operation.DISCARD: frozenset({_W}),
    Operation.LOCK: frozenset({_W, _L}),
    Operation.SUBMIT: frozenset({_L}),
    Operation.RUN: frozenset({_L}),
    Operation.QUERY: frozenset({_L}),
}


class Lifecycle:
    @staticmethod
    def next(status: ExamStatus, event: LifecycleEvent) -> ExamStatus | None:
        return _TRANSITIONS.get((status, event))

    @staticmethod
    def sources(event: LifecycleEvent) -> tuple[ExamStatus, ...]:
        """Statuses from which ``event`` applies (for conditional updates)."""
        return tuple(source for (source, ev) in _TRANSITIONS if ev is event)

    @staticmethod
    def permitted(operation: Operation) -> tuple[ExamStatus, ...]:
        """Statuses in which ``operation`` is allowed, in declaration order (for conditional updates)."""
        allowed = _PERMITTED[operation]
        return tuple(status for status in ExamStatus if status in allowed)

    @staticmethod
    def allows(status: ExamStatus, operation: Operation) -> bool:
        return status in _PERMITTED[operation]

    @staticmethod
    def require(status: ExamStatus, operation: Operation) -> None:
        """Raise the error that explains why ``operation`` is not possible now."""
        if Lifecycle.allows(status, operation):
            return
        if status is ExamStatus.ENDED:
            raise ExamEndedError()
        if status is ExamStatus.LIVE:
            raise ExamAlreadyStartedError()
        raise ExamNotLiveError()
