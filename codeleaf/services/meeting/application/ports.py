"""What the meeting use cases need from storage, as small role interfaces.

    :class:`MeetingReader`       load one room (every use case that looks a room up)
    :class:`MeetingStore`        the roster write path, with optimistic concurrency
    :class:`MeetingActivityLog`  chat / reaction / participant events of a room
    :class:`AccountMeetings`     the rooms an account is involved in (account deletion)
    :class:`MeetingCatalog`      operator read models: recent rooms and totals

One adapter per role; they may share a collection.
"""

from __future__ import annotations

from datetime import datetime
from typing import Protocol

from codeleaf.services.meeting.domain.activity import MeetingEvent
from codeleaf.services.meeting.domain.model import Meeting


class MeetingReader(Protocol):
    """Live rooms only: a room past its expiry is gone even before the TTL sweep."""

    def get(self, room_id: str) -> Meeting | None: ...

    def exists(self, room_id: str) -> bool: ...


class MeetingStore(MeetingReader, Protocol):
    """Rooms with optimistic concurrency on ``Meeting.version``.

    Roster writes (``save``/``delete``) only succeed when the stored version
    still equals ``expected_version``, so concurrent instances never lose each
    other's updates.
    """

    def insert(self, meeting: Meeting, *, expire_at: datetime) -> bool:
        """Store a new room. False if the room id is already taken."""

    def save(self, meeting: Meeting, *, expected_version: int, expire_at: datetime) -> bool:
        """Persist the roster if unchanged since ``expected_version`` was read."""

    def delete(self, room_id: str, *, expected_version: int | None = None) -> bool:
        """Remove the room (conditionally on its version when given)."""

    def mark_ended(self, room_id: str, *, at: datetime) -> bool:
        """Close a live room (kept until it expires). False if there is no such live room."""


class MeetingActivityLog(Protocol):
    """Event appends are atomic and never touch the roster version."""

    def append_event(self, room_id: str, event: MeetingEvent, *, account_id: str, keep: int,
                     expire_at: datetime) -> bool:
        """Append atomically, keeping the newest ``keep`` of that kind.

        Only succeeds while ``event.peer_id`` is still in the room and belongs
        to ``account_id``.
        """

    def events(self, room_id: str) -> list[MeetingEvent]:
        """Every stored event of the room, in no particular order."""

    def event_counts(self, room_id: str) -> dict[str, int]: ...


class AccountMeetings(Protocol):
    def involving_account(self, account_id: str) -> list[Meeting]:
        """Rooms the account owns or is a participant of."""


class MeetingCatalog(AccountMeetings, Protocol):
    """Read models for the operations console and the platform's join switch."""

    def has_attended(self, room_id: str, account_id: str) -> bool:
        """Whether the account owns the room, is in it, or was in it before (a reload leaves and rejoins)."""

    def list_recent(self, *, before: datetime | None, limit: int, is_open: bool | None = None) -> list[Meeting]:
        """Newest first; ``is_open`` True/False keeps only open / operator-closed rooms."""

    def totals(self) -> dict[str, int]:
        """``{"meetings": n, "participants": m, "open": rooms not closed,
        "openParticipants": people in open rooms}``."""
