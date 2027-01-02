"""Who is in a room and who hosts it.

Joining runs a chain of :class:`JoinRule` objects (Chain of Responsibility):
each rule may refuse the join, and new admission rules are added by appending
a rule, not by editing ``Roster.join``. Host hand-over is a
:class:`SuccessionPolicy` strategy.

Rules kept from the original product:

* the first participant becomes host;
* the creator (the owning account) becomes creator and host on joining, and
  takes the host role back when returning;
* when the host leaves, the earliest remaining joiner becomes host;
* one participant per account, display names unique (case/space-insensitive).
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Protocol

from codeleaf.services.meeting.domain.errors import (
    AccountAlreadyJoined,
    CannotRemoveHost,
    CreatorAlreadyPresent,
    DisplayNameTaken,
    MeetingEnded,
    NotHost,
    ParticipantNotFound,
    PeerNotOwned,
    RemovedFromMeeting,
)
from codeleaf.services.meeting.domain.media_mode import MediaModePolicy
from codeleaf.services.meeting.domain.model import DisplayName, Meeting, Participant


@dataclass(frozen=True)
class JoinRequest:
    peer_id: str
    name: DisplayName
    account_id: str
    at: datetime


class JoinRule(Protocol):
    def check(self, meeting: Meeting, request: JoinRequest) -> None:
        """Raise a domain error to refuse the join."""


class NotRemovedByAdmin:
    """Without this the removed browser's next heartbeat would put it straight back."""

    def check(self, meeting: Meeting, request: JoinRequest) -> None:
        if meeting.is_barred(request.peer_id, request.account_id):
            raise RemovedFromMeeting()


class PeerBelongsToAccount:
    """The ids are known to everybody in the meeting; joining with somebody else's would take over their place."""

    def check(self, meeting: Meeting, request: JoinRequest) -> None:
        existing = meeting.participants.get(request.peer_id)
        if existing is not None and existing.account_id != request.account_id:
            raise PeerNotOwned()


class CreatorNotElsewhere:
    """The creator may only be present once."""

    def check(self, meeting: Meeting, request: JoinRequest) -> None:
        if (request.account_id == meeting.owner_account_id and meeting.is_creator_present()
                and meeting.creator_peer_id != request.peer_id):
            raise CreatorAlreadyPresent()


class OneParticipantPerAccount:
    def check(self, meeting: Meeting, request: JoinRequest) -> None:
        if any(p.peer_id != request.peer_id for p in meeting.peers_of_account(request.account_id)):
            raise AccountAlreadyJoined()


class UniqueDisplayName:
    def check(self, meeting: Meeting, request: JoinRequest) -> None:
        key = request.name.key
        if any(pid != request.peer_id and p.name_key == key for pid, p in meeting.participants.items()):
            raise DisplayNameTaken()


def default_join_rules() -> tuple[JoinRule, ...]:
    return (NotRemovedByAdmin(), PeerBelongsToAccount(), CreatorNotElsewhere(), OneParticipantPerAccount(),
            UniqueDisplayName())


class SuccessionPolicy(Protocol):
    def successor(self, meeting: Meeting) -> str:
        """Peer id of the next host, or "" when the room is empty."""


class EarliestJoinerSuccession:
    def successor(self, meeting: Meeting) -> str:
        if meeting.is_empty:
            return ""
        return min(meeting.participants.values(), key=lambda p: (p.join_order, p.peer_id)).peer_id


class Roster:
    """Domain service applying roster changes to a :class:`Meeting` in memory.

    Every method returns whether the meeting changed; persistence is the
    caller's concern.
    """

    def __init__(self, rules: Sequence[JoinRule], succession: SuccessionPolicy, *,
                 stale_after: timedelta | None = None, media: MediaModePolicy = MediaModePolicy()) -> None:
        self._rules = tuple(rules)
        self._succession = succession
        self._stale_after = stale_after
        self._media = media

    def join(self, meeting: Meeting, request: JoinRequest) -> bool:
        """Add or refresh ``request.peer_id``. Re-joining with the same peer is a heartbeat."""
        if not meeting.is_open:
            raise MeetingEnded()
        self._evict_stale_sessions(meeting, request)
        for rule in self._rules:
            rule.check(meeting, request)

        is_creator = bool(request.account_id) and request.account_id == meeting.owner_account_id
        creator_was_present = meeting.is_creator_present()
        existing = meeting.participants.get(request.peer_id)
        if existing is None:
            meeting.join_seq += 1
        meeting.participants[request.peer_id] = Participant(
            peer_id=request.peer_id,
            name=request.name.value,
            account_id=request.account_id,
            is_creator=is_creator or bool(existing and existing.is_creator),
            joined_at=existing.joined_at if existing else request.at,
            join_order=existing.join_order if existing else meeting.join_seq,
            last_seen=request.at,
        )
        if is_creator and not creator_was_present:
            meeting.creator_peer_id = request.peer_id
            meeting.creator_active = True
            meeting.host_peer_id = request.peer_id
        elif not meeting.host_peer_id:
            meeting.host_peer_id = request.peer_id
        meeting.active_at = request.at
        self._media.apply(meeting, request.at)
        return True

    def leave(self, meeting: Meeting, peer: str, at: datetime) -> bool:
        if meeting.participants.pop(peer, None) is None:
            return False
        if meeting.creator_peer_id == peer:
            meeting.creator_active = False
        if meeting.host_peer_id == peer:
            meeting.host_peer_id = self._succession.successor(meeting)
        meeting.active_at = at
        self._media.apply(meeting, at)
        return True

    def remove(self, meeting: Meeting, *, actor_peer: str, target_peer: str, account_id: str,
               at: datetime) -> bool:
        meeting.member(actor_peer, account_id)
        if not meeting.is_host(actor_peer):
            raise NotHost()
        if target_peer == actor_peer:
            raise CannotRemoveHost()
        if target_peer not in meeting.participants:
            raise ParticipantNotFound()
        return self.leave(meeting, target_peer, at)

    def expel(self, meeting: Meeting, peer: str, at: datetime, *, bar_account: bool = False) -> bool:
        """An administrator removes a participant, whoever the host is. That browser stays out;
        with ``bar_account`` so does every other browser of the same account."""
        participant = meeting.participants.get(peer)
        if participant is None:
            raise ParticipantNotFound()
        meeting.barred_peers.add(peer)
        if bar_account and participant.account_id:
            meeting.barred_accounts.add(participant.account_id)
        return self.leave(meeting, peer, at)

    def end(self, meeting: Meeting, *, peer: str, account_id: str) -> bool:
        """Empty the room; only the host may. The caller then deletes it."""
        meeting.member(peer, account_id)
        if not meeting.is_host(peer):
            raise NotHost()
        meeting.participants.clear()
        meeting.host_peer_id = ""
        meeting.creator_active = False
        return True

    def remove_account(self, meeting: Meeting, account_id: str, at: datetime) -> bool:
        """Drop every participant of a deleted account and its ownership."""
        changed = False
        for participant in meeting.peers_of_account(account_id):
            changed = self.leave(meeting, participant.peer_id, at) or changed
        if meeting.owner_account_id == account_id:
            meeting.owner_account_id = ""
            changed = True
        return changed

    def _evict_stale_sessions(self, meeting: Meeting, request: JoinRequest) -> None:
        """A reload or crash leaves the old peer behind until it stops heartbeating.

        Peers of the *same account* that have not been seen within
        ``stale_after`` are dropped so the user can rejoin from a new window.
        """
        if not self._stale_after:
            return
        cutoff = request.at - self._stale_after
        for participant in meeting.peers_of_account(request.account_id):
            if participant.peer_id != request.peer_id and participant.last_seen < cutoff:
                self.leave(meeting, participant.peer_id, request.at)
