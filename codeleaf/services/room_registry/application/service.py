"""Room-number use cases. :class:`RoomRegistryService` implements
:class:`codeleaf.contracts.room_ids.RoomIdRegistry`."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from codeleaf.common import progress
from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict, ServiceUnavailable, ValidationFailed
from codeleaf.common.ids import secure_token
from codeleaf.common.logging import get_logger
from codeleaf.contracts.room_ids import RoomDirectory, RoomKind, Reservation, display
from codeleaf.services.room_registry.application.directories import DirectoryRegistry
from codeleaf.services.room_registry.application.ports import HoldStore, RoomNumberSource
from codeleaf.services.room_registry.domain.model import Hold, canonical_room_id, hash_token

log = get_logger(__name__)


@dataclass(frozen=True)
class RoomLookup:
    room_id: str
    display: str
    kind: RoomKind | None


class RoomRegistryService:
    def __init__(self, holds: HoldStore, numbers: RoomNumberSource, clock: Clock, *,
                 reservation_ttl: timedelta, max_attempts: int,
                 directories: DirectoryRegistry | None = None) -> None:
        self._holds = holds
        self._numbers = numbers
        self._clock = clock
        self._ttl = reservation_ttl
        self._max_attempts = max_attempts
        self._directories = directories or DirectoryRegistry()

    # RoomIdRegistry -------------------------------------------------------
    def register_directory(self, kind: RoomKind, directory: RoomDirectory) -> None:
        self._directories.register(kind, directory)

    def reserve(self, kind: RoomKind) -> Reservation:
        kind = RoomKind(kind)
        token = secure_token(16)
        progress.report(0.05, "Creating room…", "Looking for a free room number", stage="reserve")
        for attempt in range(1, self._max_attempts + 1):
            candidate = self._numbers.next()
            now = self._clock.now()
            hold = Hold(candidate, kind, hash_token(token), now + self._ttl)
            if not self._directories.is_used(candidate) and self._holds.insert(hold, now=now):
                progress.report(0.95, "Room number reserved", display(candidate), stage="reserve")
                return Reservation(room_id=candidate, display=display(candidate), token=token, kind=kind,
                                   expires_at=hold.expires_at)
            progress.report(min(0.9, 0.05 + attempt * 0.1), "Creating room…",
                            f"{display(candidate)} is taken, trying another", stage="reserve")
        raise _exhausted(self._max_attempts)

    def redeem(self, kind: RoomKind, room_id: str, token: str) -> None:
        canonical = canonical_room_id(room_id)
        if canonical is None:
            raise ValidationFailed("Room number is not valid")
        if not token:
            raise ValidationFailed("A reservation token is required")
        now = self._clock.now()
        hold = self._holds.get(canonical)
        # Missing, expired, other kind and wrong token look the same to the caller.
        if hold is None or not hold.redeemable_by(RoomKind(kind), token, now) \
                or not self._holds.consume(hold, now=now):
            raise Conflict("This room number reservation has expired or is not yours",
                           code="RESERVATION_INVALID")

    def allocate(self, kind: RoomKind) -> str:
        """An unused, unheld number. The owner's unique insert stays the final authority."""
        for _ in range(self._max_attempts):
            candidate = self._numbers.next()
            if not self._directories.is_used(candidate) and not self._holds.is_held(candidate,
                                                                                     now=self._clock.now()):
                return candidate
        raise _exhausted(self._max_attempts)

    def kind_of(self, room_id: str) -> RoomKind | None:
        canonical = canonical_room_id(room_id)
        return self._directories.owner_of(canonical) if canonical else None

    # Queries for the HTTP API ----------------------------------------------
    def lookup(self, raw_room_id: str) -> RoomLookup:
        canonical = canonical_room_id(raw_room_id)
        if canonical is None:
            raise ValidationFailed("Room number is not valid")
        return RoomLookup(room_id=canonical, display=display(canonical), kind=self._directories.owner_of(canonical))


def _exhausted(attempts: int) -> ServiceUnavailable:
    log.error("room_numbers_exhausted", attempts=attempts)
    return ServiceUnavailable("No room numbers are available right now; please try again shortly.")
