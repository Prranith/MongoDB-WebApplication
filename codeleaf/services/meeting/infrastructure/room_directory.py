"""Tells the room registry which numbers meetings currently use."""

from __future__ import annotations

from codeleaf.services.meeting.application.ports import MeetingReader


class MeetingRoomDirectory:
    """``contracts.room_ids.RoomDirectory`` for :attr:`RoomKind.MEETING`."""

    def __init__(self, meetings: MeetingReader) -> None:
        self._meetings = meetings

    def room_exists(self, room_id: str) -> bool:
        return self._meetings.exists(room_id)
