"""Access to the media server that large meetings use (see ``domain/media_mode.py``)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from codeleaf.contracts.events import MeetingClosed
from codeleaf.services.meeting.application.ports import MeetingReader
from codeleaf.services.meeting.application.rooms import load_meeting
from codeleaf.services.meeting.domain.errors import MediaServerNotInUse, MeetingEnded
from codeleaf.services.meeting.domain.media_mode import MediaMode
from codeleaf.services.meeting.domain.model import Meeting, peer_id


@dataclass(frozen=True)
class MediaSession:
    """Where a browser connects, and the short-lived proof that it may."""

    url: str
    token: str


class MediaServer(Protocol):
    """A media server. ``remove`` and ``close`` are best effort: they never fail the caller."""

    def session(self, room_id: str, peer: str) -> MediaSession: ...

    def remove(self, room_id: str, peer: str) -> None: ...

    def close(self, room_id: str) -> None: ...


class MediaAccess:
    """Lets members in, and puts people out who no longer belong to the meeting."""

    def __init__(self, meetings: MeetingReader, server: MediaServer | None) -> None:
        self._meetings = meetings
        self._server = server

    def session(self, room_id: str, *, peer: str, account_id: str) -> MediaSession:
        """For members of an open meeting that uses the media server right now."""
        meeting = load_meeting(self._meetings, room_id)
        member = meeting.member(peer_id(peer), account_id)
        if not meeting.is_open:
            raise MeetingEnded()
        if self._server is None or meeting.media_mode != MediaMode.SFU:
            raise MediaServerNotInUse()
        return self._server.session(meeting.room_id, member.peer_id)

    def remove(self, meeting: Meeting, peer: str) -> None:
        # Whatever the mode is now: after a switch back to direct links a browser may still be connected.
        if self._server is not None:
            self._server.remove(meeting.room_id, peer)

    def on_meeting_closed(self, event: MeetingClosed) -> None:
        if self._server is not None:
            self._server.close(event.room_id)
