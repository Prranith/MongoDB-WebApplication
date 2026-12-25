"""Read-modify-write of a meeting with optimistic concurrency.

Replaces the old per-process lock + ``replace_one`` (which lost updates across
serverless instances): a change is applied to a freshly loaded meeting and
stored only if nobody else changed the room in between; otherwise it is
retried on the new state, a bounded number of times. When a change empties
the room, the room is deleted under the same version check, except after a
voluntary leave (``empty_grace=True``): then it is kept for a short grace
period so a lone host can reload the page and rejoin.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta

from codeleaf.common.clock import Clock
from codeleaf.common.events import EventBus
from codeleaf.common.logging import get_logger
from codeleaf.contracts.events import MeetingClosed
from codeleaf.services.meeting.application.ports import MeetingStore
from codeleaf.services.meeting.domain.errors import MeetingBusy, MeetingNotFound
from codeleaf.services.meeting.domain.model import Meeting

log = get_logger(__name__)

Change = Callable[[Meeting], bool]


class Retention:
    """When a room expires: a fixed time after its last activity, sooner once empty."""

    def __init__(self, clock: Clock, seconds: int, *, empty_grace_seconds: int = 0) -> None:
        self._clock = clock
        self._ttl = timedelta(seconds=seconds)
        self._grace = timedelta(seconds=empty_grace_seconds)

    def expire_at(self) -> datetime:
        return self._clock.now() + self._ttl

    @property
    def keeps_empty_rooms(self) -> bool:
        return self._grace > timedelta(0)

    def empty_expire_at(self) -> datetime:
        return self._clock.now() + self._grace


@dataclass(frozen=True)
class MutationResult:
    meeting: Meeting
    changed: bool
    closed: bool


class MeetingMutator:
    def __init__(self, meetings: MeetingStore, retention: Retention, events: EventBus, *,
                 attempts: int = 8) -> None:
        self._meetings = meetings
        self._retention = retention
        self._events = events
        self._attempts = attempts

    def apply(self, room_id: str, change: Change, *, empty_grace: bool = False) -> MutationResult:
        """Run ``change`` (which returns whether it modified the meeting) and persist it."""
        keep_empty = empty_grace and self._retention.keeps_empty_rooms
        for _ in range(self._attempts):
            meeting = self._meetings.get(room_id)
            if meeting is None:
                raise MeetingNotFound()
            expected = meeting.version
            if not change(meeting):
                return MutationResult(meeting, changed=False, closed=False)
            meeting.version = expected + 1
            if meeting.is_empty and keep_empty:
                if self._meetings.save(meeting, expected_version=expected,
                                       expire_at=self._retention.empty_expire_at()):
                    return MutationResult(meeting, changed=True, closed=False)
            elif meeting.is_empty and not meeting.is_open:
                # An operator-closed room stays visible (closed) until it expires, like before.
                if self._meetings.save(meeting, expected_version=expected, expire_at=self._retention.expire_at()):
                    return MutationResult(meeting, changed=True, closed=False)
            elif meeting.is_empty:
                if self._meetings.delete(room_id, expected_version=expected):
                    self.announce_closed(room_id, reason="empty")
                    return MutationResult(meeting, changed=True, closed=True)
            elif self._meetings.save(meeting, expected_version=expected, expire_at=self._retention.expire_at()):
                return MutationResult(meeting, changed=True, closed=False)
            log.info("meeting_write_conflict", room_id=room_id, version=expected)
        raise MeetingBusy()

    def announce_closed(self, room_id: str, *, reason: str) -> None:
        log.info("meeting_closed", room_id=room_id, reason=reason)
        self._events.publish(MeetingClosed(room_id=room_id))
