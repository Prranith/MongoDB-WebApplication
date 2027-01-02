"""The meeting aggregate and its value objects."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime

from codeleaf.services.meeting.domain.errors import InvalidMeetingInput, NotAParticipant, PeerNotOwned

DEFAULT_TITLE = "CodeLeaf Meeting"
TITLE_MAX = 120
DISPLAY_NAME_MAX = 60

# Peer ids become Mongo field names (``participants.<peerId>``), so they must
# never contain '.', '$' or other characters with meaning to the query language.
_PEER_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _collapse(raw: str | None) -> str:
    return " ".join((raw or "").split())


def meeting_title(raw: str | None) -> str:
    return _collapse(raw)[:TITLE_MAX] or DEFAULT_TITLE


def peer_id(raw: str | None) -> str:
    value = (raw or "").strip()
    if not _PEER_ID.match(value):
        raise InvalidMeetingInput("peerId must be 1-64 letters, digits, '-' or '_'")
    return value


@dataclass(frozen=True)
class DisplayName:
    """A participant's shown name. Two names clash when equal ignoring case and spacing."""

    value: str

    @classmethod
    def parse(cls, raw: str | None, *, fallback: str) -> DisplayName:
        value = _collapse(raw) or _collapse(fallback) or "Participant"
        if len(value) > DISPLAY_NAME_MAX:
            raise InvalidMeetingInput(f"displayName must be at most {DISPLAY_NAME_MAX} characters")
        return cls(value)

    @property
    def key(self) -> str:
        return self.value.casefold()


@dataclass
class Participant:
    peer_id: str
    name: str
    account_id: str
    is_creator: bool
    joined_at: datetime
    join_order: int
    last_seen: datetime

    @property
    def name_key(self) -> str:
        return DisplayName(self.name).key


@dataclass
class Meeting:
    """One meeting room. ``version`` increases with every roster change."""

    room_id: str
    title: str
    owner_account_id: str
    created_at: datetime
    active_at: datetime
    host_peer_id: str = ""
    creator_peer_id: str = ""
    creator_active: bool = False
    participants: dict[str, Participant] = field(default_factory=dict)
    join_seq: int = 0
    version: int = 0
    #: Set when an operator closed the room. A closed room stays visible (read-only) until it expires.
    ended_at: datetime | None = None
    #: Browsers and accounts an administrator removed; they cannot come back (see ``Roster.expel``).
    barred_peers: set[str] = field(default_factory=set)
    barred_accounts: set[str] = field(default_factory=set)
    #: How sound and video travel, "mesh" or "sfu" (see ``domain/media_mode.py``).
    media_mode: str = "mesh"

    # Queries --------------------------------------------------------------
    @property
    def is_empty(self) -> bool:
        return not self.participants

    @property
    def is_open(self) -> bool:
        return self.ended_at is None

    @property
    def participant_count(self) -> int:
        return len(self.participants)

    @property
    def account_ids(self) -> list[str]:
        return sorted({p.account_id for p in self.participants.values() if p.account_id})

    def is_host(self, peer: str) -> bool:
        return bool(peer) and self.host_peer_id == peer

    def is_creator_present(self) -> bool:
        return bool(self.creator_peer_id) and self.creator_peer_id in self.participants

    def is_barred(self, peer: str, account_id: str) -> bool:
        return peer in self.barred_peers or (bool(account_id) and account_id in self.barred_accounts)

    def peers_of_account(self, account_id: str) -> list[Participant]:
        return [p for p in self.participants.values() if p.account_id == account_id]

    def other_peer_ids(self, peer: str) -> list[str]:
        return [pid for pid in self.participants if pid != peer]

    def member(self, peer: str, account_id: str) -> Participant:
        """The caller's own participant, or an error explaining why not."""
        participant = self.participants.get(peer)
        if participant is None:
            raise NotAParticipant()
        if participant.account_id != account_id:
            raise PeerNotOwned()
        return participant

    def member_or_none(self, peer: str | None, account_id: str) -> Participant | None:
        participant = self.participants.get(peer or "")
        return participant if participant is not None and participant.account_id == account_id else None
