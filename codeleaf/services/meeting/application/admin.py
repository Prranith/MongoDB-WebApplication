"""``contracts.meeting.MeetingAdmin``: what the operations console may see and do."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from codeleaf.common.clock import iso
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.pagination import clamp_limit
from codeleaf.contracts import room_ids
from codeleaf.contracts.meeting import MEETING_STATUSES
from codeleaf.services.meeting.application.lifecycle import MeetingLifecycle
from codeleaf.services.meeting.application.ports import MeetingActivityLog, MeetingCatalog, MeetingReader
from codeleaf.services.meeting.domain.model import Meeting


def meeting_summary(meeting: Meeting) -> dict[str, Any]:
    return {
        "roomId": meeting.room_id,
        "display": room_ids.display(meeting.room_id),
        "title": meeting.title,
        "ownerAccountId": meeting.owner_account_id,
        "hostPeerId": meeting.host_peer_id,
        "participantCount": meeting.participant_count,
        "isOpen": meeting.is_open,
        "createdAt": iso(meeting.created_at),
        "endedAt": iso(meeting.ended_at) if meeting.ended_at else "",
        "activeAt": iso(meeting.active_at),
    }


def participant_views(meeting: Meeting) -> list[dict[str, Any]]:
    return [{"peerId": p.peer_id, "name": p.name, "accountId": p.account_id, "isCreator": p.is_creator,
             "isHost": meeting.is_host(p.peer_id), "joinedAt": iso(p.joined_at), "lastSeen": iso(p.last_seen)}
            for p in sorted(meeting.participants.values(), key=lambda p: p.join_order)]


class MeetingAdminService:
    """``contracts.meeting.MeetingAdmin`` over the catalog read models and the lifecycle."""

    #: Newest events returned by ``meeting_detail`` (the room keeps a bounded number per kind anyway).
    EVENT_LOG_LIMIT = 500

    def __init__(self, meetings: MeetingReader, log: MeetingActivityLog, catalog: MeetingCatalog,
                 lifecycle: MeetingLifecycle) -> None:
        self._meetings = meetings
        self._log = log
        self._catalog = catalog
        self._lifecycle = lifecycle

    def list_meetings(self, *, before: datetime | None = None, limit: int = 50,
                      status: str = "") -> list[dict[str, Any]]:
        if status and status not in MEETING_STATUSES:
            raise ValidationFailed(f"status must be one of {', '.join(MEETING_STATUSES)}")
        is_open = None if not status else status == "open"
        meetings = self._catalog.list_recent(before=before, limit=clamp_limit(limit, maximum=200), is_open=is_open)
        return [{**meeting_summary(m), "participants": participant_views(m)} for m in meetings]

    def meeting_detail(self, room_id: str) -> dict[str, Any] | None:
        meeting = self._meetings.get(room_ids.normalize(room_id))
        if meeting is None:
            return None
        return {**meeting_summary(meeting), "creatorPeerId": meeting.creator_peer_id,
                "creatorActive": meeting.creator_active, "participants": participant_views(meeting),
                "eventCounts": self._log.event_counts(meeting.room_id),
                "events": self._event_log(meeting.room_id)}

    def _event_log(self, room_id: str) -> list[dict[str, Any]]:
        events = sorted(self._log.events(room_id), key=lambda e: (e.created_at, e.id), reverse=True)
        return [{"id": e.id, "kind": e.kind, "peerId": e.peer_id, "senderName": e.sender_name,
                 "createdAt": iso(e.created_at), "payload": dict(e.payload)} for e in events[:self.EVENT_LOG_LIMIT]]

    def close(self, room_id: str, *, actor: str) -> None:
        self._lifecycle.close(room_id, actor=actor)

    def delete(self, room_id: str, *, actor: str) -> None:
        self._lifecycle.delete(room_id, actor=actor)

    def remove_participant(self, room_id: str, peer_id: str, *, bar_account: bool = False, actor: str) -> None:
        self._lifecycle.expel(room_id, peer=peer_id, bar_account=bar_account, actor=actor)

    def is_member(self, room_id: str, account_id: str) -> bool:
        return bool(account_id) and self._catalog.has_attended(room_ids.normalize(room_id), account_id)

    def meetings_of_user(self, user_id: str) -> list[dict[str, Any]]:
        return [meeting_summary(m) for m in self._catalog.involving_account(user_id)]

    def stats(self) -> dict[str, int]:
        return self._catalog.totals()
