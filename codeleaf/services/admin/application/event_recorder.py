"""Keeps the domain events an administrator wants to look back at."""

from __future__ import annotations

from codeleaf.common.events import DomainEvent, EventBus
from codeleaf.contracts.events import (
    ExamEnded,
    ExamPurged,
    ExamScheduled,
    ExamStarted,
    MeetingClosed,
    ParticipantReinstated,
    UserDeleted,
    UserRegistered,
    ViolationLimitReached,
)
from codeleaf.services.admin.application.ports import PlatformEventLog

#: event -> (action, field naming the target, field naming who did it, other fields worth keeping).
#: Names and e-mail addresses are left out: an erased account must not live on here.
_KEPT: dict[type[DomainEvent], tuple[str, str, str, tuple[str, ...]]] = {
    UserRegistered: ("account.registered", "user_id", "user_id", ()),
    UserDeleted: ("account.deleted", "user_id", "user_id", ()),
    ExamScheduled: ("exam.scheduled", "room_id", "mentor_id", ("scheduled_start_at",)),
    ExamStarted: ("exam.started", "room_id", "mentor_id", ()),
    ExamEnded: ("exam.ended", "room_id", "mentor_id", ("reason",)),
    ExamPurged: ("exam.purged", "room_id", "", ()),
    ParticipantReinstated: ("exam.participant_reinstated", "room_id", "", ("student_id",)),
    ViolationLimitReached: ("exam.violation_limit", "room_id", "", ("student_id", "violation_type", "reason")),
    MeetingClosed: ("meeting.closed", "room_id", "", ()),
}

PLATFORM_ACTIONS = tuple(kept[0] for kept in _KEPT.values())


class EventRecorder:
    def __init__(self, log: PlatformEventLog) -> None:
        self._log = log

    def listen(self, events: EventBus) -> None:
        for event_type in _KEPT:
            events.subscribe(event_type, self.record)

    def record(self, event: DomainEvent) -> None:
        action, target, actor, details = _KEPT[type(event)]
        self._log.append(action=action, target=str(getattr(event, target)),
                         actor_id=str(getattr(event, actor)) if actor else "", at=event.occurred_at,
                         details={name: getattr(event, name) for name in details})
