"""Joining, leaving, host controls, status and peer discovery."""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.contracts.events import UserDeleted
from codeleaf.services.meeting.application.media import MediaAccess
from codeleaf.services.meeting.application.mutations import MeetingMutator
from codeleaf.services.meeting.application.ports import AccountMeetings, MeetingReader
from codeleaf.services.meeting.application.rooms import canonical_room_id, load_meeting
from codeleaf.services.meeting.domain.errors import MeetingNotFound, RemovedFromMeeting
from codeleaf.services.meeting.domain.media_mode import MediaMode
from codeleaf.services.meeting.domain.model import DisplayName, Meeting, Participant, peer_id
from codeleaf.services.meeting.domain.roster import JoinRequest, Roster

log = get_logger(__name__)


@dataclass(frozen=True)
class MeetingView:
    """A meeting as seen by one caller. ``viewer`` is set only for the caller's own peer."""

    meeting: Meeting
    viewer: Participant | None

    @property
    def is_host(self) -> bool:
        return self.viewer is not None and self.meeting.is_host(self.viewer.peer_id)


class RosterService:
    """Joining, leaving and removal (through the mutator) and the members-only roster reads."""

    def __init__(self, meetings: MeetingReader, accounts: AccountMeetings, mutator: MeetingMutator, roster: Roster,
                 clock: Clock, media: MediaAccess) -> None:
        self._meetings = meetings
        self._accounts = accounts
        self._mutator = mutator
        self._roster = roster
        self._clock = clock
        self._media = media

    # Commands ---------------------------------------------------------------
    def join(self, room_id: str, *, peer: str, display_name: str | None, account_id: str,
             account_name: str) -> MeetingView:
        """Join, or refresh presence when called again with the same peer (heartbeat)."""
        room_id = canonical_room_id(room_id)
        request = JoinRequest(peer_id=peer_id(peer), name=DisplayName.parse(display_name, fallback=account_name),
                              account_id=account_id, at=self._clock.now())
        before: set[str] = set()

        def change(meeting: Meeting) -> bool:
            before.clear()
            before.update(meeting.participants)
            return self._roster.join(meeting, request)

        result = self._mutator.apply(room_id, change)
        for evicted in before - set(result.meeting.participants):   # an older window of the same account
            self._media.remove(result.meeting, evicted)
        return MeetingView(result.meeting, result.meeting.participants[request.peer_id])

    def leave(self, room_id: str, *, peer: str, account_id: str) -> None:
        """Idempotent: leaving a room you are not in (or that is gone) is a no-op."""
        room_id = canonical_room_id(room_id)
        peer = peer_id(peer)
        modes: list[str] = []

        def change(meeting: Meeting) -> bool:
            modes[:] = [meeting.media_mode]
            if peer not in meeting.participants:
                return False
            meeting.member(peer, account_id)
            return self._roster.leave(meeting, peer, self._clock.now())

        try:
            result = self._mutator.apply(room_id, change, empty_grace=True)
        except MeetingNotFound:
            return
        # Whoever left must not go on listening. Small meetings are spared the extra request.
        if result.changed and modes == [MediaMode.SFU]:
            self._media.remove(result.meeting, peer)

    def remove(self, room_id: str, *, actor_peer: str, target_peer: str, account_id: str) -> None:
        """The host removes another participant."""
        room_id = canonical_room_id(room_id)
        actor, target = peer_id(actor_peer), peer_id(target_peer)
        result = self._mutator.apply(room_id, lambda m: self._roster.remove(
            m, actor_peer=actor, target_peer=target, account_id=account_id, at=self._clock.now()))
        self._media.remove(result.meeting, target)

    # Queries ----------------------------------------------------------------
    def status(self, room_id: str, *, peer: str | None, account_id: str) -> MeetingView:
        meeting = load_meeting(self._meetings, room_id)
        if meeting.is_barred(peer or "", account_id):
            raise RemovedFromMeeting()
        return MeetingView(meeting, meeting.member_or_none(peer, account_id))

    def peers(self, room_id: str, *, peer: str, account_id: str) -> list[str]:
        """Peer ids to connect to (everyone but the caller). Members only."""
        meeting = load_meeting(self._meetings, room_id)
        me = peer_id(peer)
        meeting.member(me, account_id)
        return meeting.other_peer_ids(me)

    # Reactions --------------------------------------------------------------
    def on_user_deleted(self, event: UserDeleted) -> None:
        for meeting in self._accounts.involving_account(event.user_id):
            peers = [p.peer_id for p in meeting.peers_of_account(event.user_id)]
            try:
                self._mutator.apply(meeting.room_id,
                                    lambda m: self._roster.remove_account(m, event.user_id, self._clock.now()))
            except MeetingNotFound:
                continue
            for peer in peers:
                self._media.remove(meeting, peer)
        log.info("meeting_account_removed", user_id=event.user_id)
