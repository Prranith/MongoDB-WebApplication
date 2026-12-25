"""Room-number parsing and loading shared by the meeting use cases."""

from __future__ import annotations

from codeleaf.contracts import room_ids
from codeleaf.services.meeting.application.ports import MeetingReader
from codeleaf.services.meeting.domain.errors import MeetingNotFound
from codeleaf.services.meeting.domain.model import Meeting


def canonical_room_id(raw: str) -> str:
    """Normalised room number; anything that cannot be a room is simply not found."""
    room_id = room_ids.normalize(raw)
    if not room_ids.is_valid(room_id):
        raise MeetingNotFound()
    return room_id


def load_meeting(meetings: MeetingReader, raw_room_id: str) -> Meeting:
    meeting = meetings.get(canonical_room_id(raw_room_id))
    if meeting is None:
        raise MeetingNotFound()
    return meeting
