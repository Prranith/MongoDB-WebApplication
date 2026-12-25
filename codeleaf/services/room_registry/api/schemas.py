from __future__ import annotations

from codeleaf.common.clock import iso
from codeleaf.common.http.schema import ApiModel
from codeleaf.contracts.room_ids import Reservation, RoomKind
from codeleaf.services.room_registry.application.service import RoomLookup


class ReserveIn(ApiModel):
    kind: RoomKind


class ReservationOut(ApiModel):
    room_id: str
    display: str
    token: str
    kind: RoomKind
    expires_at: str

    @classmethod
    def of(cls, reservation: Reservation) -> "ReservationOut":
        return cls(room_id=reservation.room_id, display=reservation.display, token=reservation.token,
                   kind=reservation.kind, expires_at=iso(reservation.expires_at) or "")


class RoomLookupOut(ApiModel):
    room_id: str
    display: str
    kind: RoomKind | None

    @classmethod
    def of(cls, lookup: RoomLookup) -> "RoomLookupOut":
        return cls(room_id=lookup.room_id, display=lookup.display, kind=lookup.kind)
