"""Creating, ending and closing meetings."""

from __future__ import annotations

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict, ValidationFailed
from codeleaf.common.logging import get_logger
from codeleaf.contracts import room_ids
from codeleaf.contracts.room_ids import Reservation, RoomIdRegistry, RoomKind
from codeleaf.services.meeting.application.media import MediaAccess
from codeleaf.services.meeting.application.mutations import MeetingMutator, Retention
from codeleaf.services.meeting.application.ports import MeetingStore
from codeleaf.services.meeting.application.rooms import canonical_room_id
from codeleaf.services.meeting.domain.errors import MeetingNotFound, RoomNumberUnavailable
from codeleaf.services.meeting.domain.model import Meeting, meeting_title
from codeleaf.services.meeting.domain.roster import Roster

log = get_logger(__name__)

_ALLOCATION_ATTEMPTS = 5


class MeetingLifecycle:
    def __init__(self, meetings: MeetingStore, registry: RoomIdRegistry, mutator: MeetingMutator,
                 roster: Roster, retention: Retention, clock: Clock, media: MediaAccess) -> None:
        self._meetings = meetings
        self._registry = registry
        self._mutator = mutator
        self._roster = roster
        self._retention = retention
        self._clock = clock
        self._media = media

    def reserve(self) -> Reservation:
        """Hold a number for the create screen so the creator can share it early."""
        return self._registry.reserve(RoomKind.MEETING)

    def create(self, *, owner_account_id: str, title: str | None, room_id: str | None = None,
               reservation_token: str | None = None) -> Meeting:
        """Create a room, using the reserved number when the reservation is still valid."""
        if room_id and not reservation_token:
            raise ValidationFailed("reservationToken is required when roomId is given")
        now = self._clock.now()
        candidate = self._redeemed(room_id, reservation_token)
        for _ in range(_ALLOCATION_ATTEMPTS):
            number = candidate or self._registry.allocate(RoomKind.MEETING)
            candidate = None
            meeting = Meeting(room_id=number, title=meeting_title(title), owner_account_id=owner_account_id,
                              created_at=now, active_at=now)
            if self._meetings.insert(meeting, expire_at=self._retention.expire_at()):
                log.info("meeting_created", room_id=number)
                return meeting
        raise RoomNumberUnavailable()

    def end(self, room_id: str, *, peer_id: str, account_id: str) -> None:
        """Host ends the meeting for everybody: the room is deleted at once."""
        room_id = canonical_room_id(room_id)
        self._mutator.apply(room_id, lambda m: self._roster.end(m, peer=peer_id, account_id=account_id))

    def close(self, room_id: str, *, actor: str) -> None:
        """Operator closes a room regardless of who is in it. The room is kept, closed, until it
        expires (nobody can join it any more), as the operations console always showed it."""
        room_id = canonical_room_id(room_id)
        if not self._meetings.mark_ended(room_id, at=self._clock.now()):
            raise MeetingNotFound()
        log.info("meeting_closed_by_operator", room_id=room_id, actor=actor)
        self._mutator.announce_closed(room_id, reason="admin")

    def delete(self, room_id: str, *, actor: str) -> None:
        """Operator removes a room (open or closed) at once."""
        room_id = canonical_room_id(room_id)
        if not self._meetings.delete(room_id):
            raise MeetingNotFound()
        log.info("meeting_deleted_by_operator", room_id=room_id, actor=actor)
        self._mutator.announce_closed(room_id, reason="admin")

    def expel(self, room_id: str, *, peer: str, bar_account: bool, actor: str) -> None:
        """Operator removes one participant; an emptied room gets the usual grace period."""
        room_id = canonical_room_id(room_id)
        result = self._mutator.apply(room_id, lambda m: self._roster.expel(
            m, peer, self._clock.now(), bar_account=bar_account), empty_grace=True)
        self._media.remove(result.meeting, peer)
        log.info("meeting_participant_removed_by_operator", room_id=room_id, actor=actor)

    def _redeemed(self, room_id: str | None, token: str | None) -> str | None:
        if not room_id:
            return None
        number = room_ids.normalize(room_id)
        try:
            self._registry.redeem(RoomKind.MEETING, number, token or "")
        except (Conflict, ValidationFailed):
            # Expired or foreign reservation: fall back to a fresh number,
            # which the response reports.
            log.info("meeting_reservation_not_redeemed", room_id=number)
            return None
        return number
