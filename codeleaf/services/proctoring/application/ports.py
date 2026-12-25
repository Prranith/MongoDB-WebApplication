"""What the proctoring use cases need from storage.

The storage needs are split into role interfaces (Interface Segregation): the
reporter only tallies and claims, the ledger service only reads and maintains.
One adapter (``MongoLedgerStore``) plays both roles over the same collection.
"""

from __future__ import annotations

from datetime import datetime
from typing import Protocol

from codeleaf.services.proctoring.domain.model import Ledger, ViolationType


class ViolationTally(Protocol):
    """The write path a violation report takes (used by ``ViolationReporter``)."""

    def count_once(self, room_id: str, student_id: str, violation: ViolationType, *, now: datetime,
                   window_seconds: float) -> bool:
        """Atomically add one to ``violation`` unless one was counted less than
        ``window_seconds`` before ``now``. True when this report was counted."""

    def get(self, room_id: str, student_id: str) -> Ledger | None: ...

    def claim_limit_report(self, room_id: str, student_id: str, violation: ViolationType) -> bool:
        """Atomically mark the limit of ``violation`` as reported; True only for the first caller."""


class LedgerRecords(Protocol):
    """Reading and maintaining ledgers (used by ``ProctoringLedgerService``)."""

    def many(self, room_id: str, student_ids: list[str]) -> dict[str, Ledger]: ...

    def page(self, room_id: str, *, after: str | None, limit: int) -> list[Ledger]:
        """Ledgers of a room ordered by student id, starting after ``after``."""

    def reset(self, room_id: str, student_id: str) -> None: ...

    def delete_room(self, room_id: str) -> int: ...


class LedgerStore(ViolationTally, LedgerRecords, Protocol):
    """Both roles together: what the composition root builds one adapter for."""
