"""Meeting operations for the admin console. Provided by ``services.meeting``."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Protocol


#: ``status`` filter values for :meth:`MeetingAdmin.list_meetings`: rooms that are open (including fresh, still
#: empty ones), or rooms an operator closed (kept until they expire). "" lists both.
MEETING_STATUSES = ("open", "closed")


class MeetingAdmin(Protocol):
    def list_meetings(self, *, before: datetime | None = None, limit: int = 50,
                      status: str = "") -> list[dict[str, Any]]:
        """Newest first, each with its participants."""

    def meeting_detail(self, room_id: str) -> dict[str, Any] | None:
        """Room, participants, ``eventCounts`` and ``events`` (the newest stored events, newest first)."""

    def close(self, room_id: str, *, actor: str) -> None:
        """Close the room: it stays listed (closed) until it expires; nobody can join it."""

    def delete(self, room_id: str, *, actor: str) -> None:
        """Remove the room at once."""

    def remove_participant(self, room_id: str, peer_id: str, *, bar_account: bool = False, actor: str) -> None:
        """Take one participant out. Their browser cannot rejoin; with ``bar_account`` neither can their account.
        Raises ``NotFound`` when the room or the participant is gone."""

    def is_member(self, room_id: str, account_id: str) -> bool:
        """Whether the account owns the room, is in it, or was in it before."""

    def meetings_of_user(self, user_id: str) -> list[dict[str, Any]]: ...

    def stats(self) -> dict[str, int]: ...
