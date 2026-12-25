"""Room-registry domain: room numbers and reservation holds. Pure Python."""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import datetime

from codeleaf.common.ids import constant_time_equals, sha256_hex
from codeleaf.contracts.room_ids import RoomKind, is_valid, normalize

ROOM_NUMBER_DIGITS = 11


def canonical_room_id(raw: str | None) -> str | None:
    """The canonical room id for user input, or None when it is not a room number."""
    value = normalize(raw)
    return value if value and is_valid(value) else None


def hash_token(token: str) -> str:
    """Reservation tokens are stored hashed, so a database leak cannot redeem them."""
    return sha256_hex(token)


class SecureRoomNumbers:
    """Draws uniformly random 11-digit numbers with no leading zero."""

    def next(self) -> str:
        first = str(secrets.randbelow(9) + 1)
        return first + "".join(str(secrets.randbelow(10)) for _ in range(ROOM_NUMBER_DIGITS - 1))


@dataclass(frozen=True)
class Hold:
    """A stored reservation: a room number held for one creator for a while."""

    room_id: str
    kind: RoomKind
    token_hash: str
    expires_at: datetime

    def is_live(self, now: datetime) -> bool:
        return self.expires_at > now

    def redeemable_by(self, kind: RoomKind, token: str, now: datetime) -> bool:
        # Every check runs, and the token comparison is constant time, so a
        # failing redeem reveals nothing about which condition failed.
        token_ok = constant_time_equals(self.token_hash, hash_token(token))
        return token_ok and self.kind is kind and self.is_live(now)
