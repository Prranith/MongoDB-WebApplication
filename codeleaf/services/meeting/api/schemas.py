from __future__ import annotations

from typing import Any

from pydantic import Field

from codeleaf.common.clock import iso
from codeleaf.common.http.schema import ApiModel
from codeleaf.contracts import room_ids
from codeleaf.contracts.room_ids import Reservation
from codeleaf.services.meeting.application.roster import MeetingView
from codeleaf.services.meeting.domain.activity import MeetingEvent
from codeleaf.services.meeting.domain.model import DISPLAY_NAME_MAX, TITLE_MAX, Meeting

_PEER = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


# Requests -------------------------------------------------------------------
class CreateMeetingIn(ApiModel):
    title: str = Field(default="", max_length=TITLE_MAX * 2)  # collapsed and trimmed to 120 by the domain
    room_id: str | None = Field(default=None, max_length=40)
    reservation_token: str | None = Field(default=None, max_length=200)


class JoinIn(ApiModel):
    peer_id: str = _PEER
    display_name: str = Field(default="", max_length=DISPLAY_NAME_MAX * 2)


class PeerIn(ApiModel):
    peer_id: str = _PEER


class EventIn(ApiModel):
    peer_id: str = _PEER
    type: str = Field(min_length=1, max_length=40)
    payload: dict[str, Any] = Field(default_factory=dict)


# Responses ------------------------------------------------------------------
class ReservationOut(ApiModel):
    room_id: str
    display: str
    token: str
    expires_at: str

    @classmethod
    def of(cls, reservation: Reservation) -> ReservationOut:
        return cls(room_id=reservation.room_id, display=reservation.display, token=reservation.token,
                   expires_at=iso(reservation.expires_at) or "")


class MeetingCreatedOut(ApiModel):
    room_id: str
    display: str
    title: str
    created_at: str

    @classmethod
    def of(cls, meeting: Meeting) -> MeetingCreatedOut:
        return cls(room_id=meeting.room_id, display=room_ids.display(meeting.room_id), title=meeting.title,
                   created_at=iso(meeting.created_at) or "")


class JoinOut(ApiModel):
    room_id: str
    title: str
    participant_count: int
    host_peer_id: str
    is_host: bool
    is_creator: bool
    #: How to connect to the others: "mesh" (directly) or "sfu" (POST .../media-session).
    media_mode: str = "mesh"

    @classmethod
    def of(cls, view: MeetingView) -> JoinOut:
        m = view.meeting
        return cls(room_id=m.room_id, title=m.title, participant_count=m.participant_count,
                   host_peer_id=m.host_peer_id, is_host=view.is_host,
                   is_creator=bool(view.viewer and view.viewer.is_creator), media_mode=m.media_mode)


class MediaSessionOut(ApiModel):
    url: str
    token: str


class ParticipantOut(ApiModel):
    peer_id: str
    name: str
    is_creator: bool
    is_host: bool


class StatusOut(ApiModel):
    """Participants are listed only for callers who are in the meeting."""

    room_id: str
    display: str
    title: str
    participant_count: int
    host_peer_id: str
    is_host: bool
    is_member: bool
    created_at: str
    active_at: str
    participants: list[ParticipantOut]
    #: False once an operator closed the room (it is kept, read-only, until it expires).
    is_open: bool = True
    ended_at: str = ""
    media_mode: str = "mesh"

    @classmethod
    def of(cls, view: MeetingView) -> StatusOut:
        m = view.meeting
        members = sorted(m.participants.values(), key=lambda p: p.join_order) if view.viewer else []
        return cls(room_id=m.room_id, display=room_ids.display(m.room_id), title=m.title,
                   participant_count=m.participant_count, host_peer_id=m.host_peer_id if view.viewer else "",
                   is_host=view.is_host, is_member=view.viewer is not None,
                   created_at=iso(m.created_at) or "", active_at=iso(m.active_at) or "",
                   participants=[ParticipantOut(peer_id=p.peer_id, name=p.name, is_creator=p.is_creator,
                                                is_host=m.is_host(p.peer_id)) for p in members],
                   is_open=m.is_open, ended_at=iso(m.ended_at) or "" if m.ended_at else "", media_mode=m.media_mode)


class EventOut(ApiModel):
    id: str
    type: str
    peer_id: str
    sender_name: str
    created_at: str
    payload: dict[str, Any]

    @classmethod
    def of(cls, event: MeetingEvent) -> EventOut:
        return cls(id=event.id, type=event.kind, peer_id=event.peer_id, sender_name=event.sender_name,
                   created_at=iso(event.created_at) or "", payload=event.payload)


class PeersOut(ApiModel):
    peer_ids: list[str]
    count: int
