"""Deciding whether a request may proceed: the one enforcement point of every switch."""

from __future__ import annotations

from codeleaf.common.errors import ServiceUnavailable
from codeleaf.common.logging import get_logger
from codeleaf.contracts.platform import FEATURE_DISABLED
from codeleaf.services.platform_controls.application.ports import Seats
from codeleaf.services.platform_controls.domain import catalogue, routes
from codeleaf.services.platform_controls.domain.model import Block, PlatformState

log = get_logger(__name__)


def refused(block: Block) -> ServiceUnavailable:
    return ServiceUnavailable(block.message, code=FEATURE_DISABLED, details={"feature": block.feature})


class Enforcement:
    """Pure decisions on a request line; only a refused join asks who is already in the room."""

    def __init__(self, seats: Seats) -> None:
        self._seats = seats

    def block(self, state: PlatformState, method: str, path: str) -> tuple[Block, str, str] | None:
        """``(block, feature with seats, room)`` for a request that is refused, or refused unless seated."""
        found = routes.rule_for(method, path)
        rule, room = found if found else (None, "")
        seated = rule.feature if rule and rule.feature in routes.SEAT_FEATURES else ""
        maintenance = state.maintenance
        if maintenance.enabled:
            closed = Block(catalogue.MAINTENANCE, maintenance.shown_message)
            if routes.closed_by_maintenance(method, path, include_running=maintenance.include_running):
                return closed, "", ""
            if seated:
                return closed, seated, room
        block = state.block_for(rule.feature) if rule else None
        return (block, seated, room) if block else None

    def language_block(self, state: PlatformState, language: object) -> Block | None:
        key = routes.language_of(language)
        return state.block_for(key) if key else None

    def has_seat(self, feature: str, room: str, account_id: str) -> bool:
        """Whether the account is already in the room. If that cannot be read, nobody is locked out."""
        try:
            check = self._seats.in_exam if feature == catalogue.EXAM_JOIN else self._seats.in_meeting
            return check(room, account_id)
        except Exception as exc:  # noqa: BLE001 - never cut a running exam off because a read failed
            log.warning("platform_seat_check_failed", feature=feature, error=type(exc).__name__)
            return True
