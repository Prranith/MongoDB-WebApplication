"""Exam integrity signals. Provided by ``services.proctoring``.

Proctoring counts violations (fullscreen exits, external pastes and, with strict
proctoring, tab switches, screenshots and the like) against the room's policy. When a student reaches a limit it publishes
``ViolationLimitReached``; exam reacts by removing the student.

The ledger contract is read-only. Counts are cleared only by proctoring
itself, when it observes ``ParticipantReinstated`` (or ``ExamPurged``), so a
consumer never needs to (and cannot) reset them on command.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol


@dataclass(frozen=True)
class ViolationCounts:
    fullscreen_exits: int = 0
    copy_paste_attempts: int = 0
    last_flagged_at: datetime | None = None
    last_fullscreen_exit_at: datetime | None = None
    last_copy_paste_at: datetime | None = None
    strict: Mapping[str, int] = field(default_factory=dict)   # strict kinds that happened, e.g. {"tab_switch": 1}

    @property
    def total(self) -> int:
        return self.fullscreen_exits + self.copy_paste_attempts + sum(self.strict.values())


class ProctoringLedger(Protocol):
    def counts(self, room_id: str, student_ids: list[str]) -> dict[str, ViolationCounts]:
        """Counts for every requested student; students never flagged get zeros."""
        ...
