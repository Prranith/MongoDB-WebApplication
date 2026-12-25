"""Proctoring counts as the exam reads them (Adapter + Null Object).

The proctoring ledger is an optional collaborator. :class:`LedgerViolationCounter`
is the one place that resolves it and handles its absence, so the roster, the
leaderboard and the results read counts without null-checks.
"""

from __future__ import annotations

from collections.abc import Callable

from codeleaf.contracts.proctoring import ProctoringLedger, ViolationCounts


class LedgerViolationCounter:
    """``ViolationCounter`` over the lazily resolved ``ProctoringLedger``; empty when it is absent."""

    def __init__(self, ledger: Callable[[], ProctoringLedger | None]) -> None:
        self._ledger = ledger

    def counts_for(self, room_id: str, student_ids: list[str]) -> dict[str, ViolationCounts]:
        if not student_ids:
            return {}
        ledger = self._ledger()
        if ledger is None:
            return {}
        return ledger.counts(room_id, student_ids)
