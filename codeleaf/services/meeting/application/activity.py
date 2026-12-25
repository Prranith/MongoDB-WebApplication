"""Posting and reading meeting activity (chat, reactions, participant events)."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.ids import short_hex
from codeleaf.common.pagination import clamp_limit
from codeleaf.services.meeting.application.mutations import Retention
from codeleaf.services.meeting.application.ports import MeetingActivityLog, MeetingReader
from codeleaf.services.meeting.application.rooms import load_meeting
from codeleaf.services.meeting.domain.activity import (
    EventPolicies,
    MeetingEvent,
    ensure_payload_size,
    event_id,
    since_bound,
)
from codeleaf.services.meeting.domain.errors import MeetingBusy
from codeleaf.services.meeting.domain.model import peer_id

MAX_PAGE = 500


@dataclass(frozen=True)
class EventPage:
    items: list[MeetingEvent]
    next_since: str | None


class ActivityService:
    """Posts and lists a room's events, as each event kind's policy allows."""

    def __init__(self, meetings: MeetingReader, log: MeetingActivityLog, policies: EventPolicies,
                 retention: Retention, clock: Clock, *, events_kept: int,
                 id_suffix: Callable[[], str] = lambda: short_hex(8)) -> None:
        self._meetings = meetings
        self._log = log
        self._policies = policies
        self._retention = retention
        self._clock = clock
        self._kept = events_kept
        self._suffix = id_suffix

    def post(self, room_id: str, *, peer: str, account_id: str, kind: str,
             payload: Mapping[str, Any]) -> MeetingEvent:
        ensure_payload_size(payload)
        policy = self._policies.get(kind)
        clean = policy.normalize(payload)
        me = peer_id(peer)
        meeting = load_meeting(self._meetings, room_id)
        sender = meeting.member(me, account_id)
        now = self._clock.now()
        event = MeetingEvent(id=event_id(now, self._suffix()), kind=policy.kind, peer_id=me,
                             sender_name=sender.name, created_at=now, payload=clean)
        return self._append_or_fail(meeting.room_id, event, me=me, account_id=account_id)

    def _append_or_fail(self, room_id: str, event: MeetingEvent, *, me: str, account_id: str) -> MeetingEvent:
        """Store ``event`` or raise: never answer with an event nobody will see.

        A failed guarded append means the caller left, or the room closed,
        between the read and the write. Re-reading raises the precise error;
        if the caller is (again) a member, the append is retried once with the
        fresh sender name, and a second failure answers ``MeetingBusy``.
        """
        if self._append(room_id, event, account_id):
            return event
        sender = load_meeting(self._meetings, room_id).member(me, account_id)
        retried = replace(event, sender_name=sender.name)
        if self._append(room_id, retried, account_id):
            return retried
        raise MeetingBusy()

    def _append(self, room_id: str, event: MeetingEvent, account_id: str) -> bool:
        return self._log.append_event(room_id, event, account_id=account_id, keep=self._kept,
                                      expire_at=self._retention.expire_at())

    def list(self, room_id: str, *, peer: str, account_id: str, since: str | None = None,
             kind: str | None = None, limit: int | None = None) -> EventPage:
        """Events after ``since`` that the caller may see, oldest first."""
        me = peer_id(peer)
        meeting = load_meeting(self._meetings, room_id)
        meeting.member(me, account_id)
        bound = since_bound(since)
        if kind:
            self._policies.get(kind)
        visible = sorted(
            (e for e in self._log.events(meeting.room_id)
             if e.id > bound and (not kind or e.kind == kind) and self._policies.visible_to(e, me)),
            key=lambda e: e.id)
        size = clamp_limit(limit, default=100, maximum=MAX_PAGE)
        page = visible[:size]
        return EventPage(page, page[-1].id if len(visible) > size else None)
