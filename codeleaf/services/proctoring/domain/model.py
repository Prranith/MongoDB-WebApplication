"""Proctoring domain: violation kinds, their rules, and the limit assessment. Pure Python.

Each violation kind is a :class:`ViolationRule` strategy (whether the room
enforces it, what its limit is, how a breach is explained). Adding a kind
means adding a rule to :data:`RULES`; the use cases do not change.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Mapping, Protocol

from codeleaf.contracts.exam import ProctoringPolicy


class ViolationType(str, Enum):
    FULLSCREEN_EXIT = "fullscreen_exit"
    COPY_PASTE = "copy_paste"


class ViolationRule(Protocol):
    type: ViolationType

    def enforced(self, policy: ProctoringPolicy) -> bool: ...

    def limit(self, policy: ProctoringPolicy) -> int: ...

    def reason(self, limit: int) -> str: ...


class FullscreenExitRule:
    type = ViolationType.FULLSCREEN_EXIT

    def enforced(self, policy: ProctoringPolicy) -> bool:
        return policy.fullscreen_required

    def limit(self, policy: ProctoringPolicy) -> int:
        return max(1, policy.max_fullscreen_exits)

    def reason(self, limit: int) -> str:
        return f"Fullscreen exit limit reached ({limit})."


class CopyPasteRule:
    type = ViolationType.COPY_PASTE

    def enforced(self, policy: ProctoringPolicy) -> bool:
        return policy.block_copy_paste

    def limit(self, policy: ProctoringPolicy) -> int:
        return max(1, policy.max_copy_paste_attempts)

    def reason(self, limit: int) -> str:
        return f"Copy/paste attempt limit reached ({limit})."


RULES: Mapping[ViolationType, ViolationRule] = {rule.type: rule for rule in (FullscreenExitRule(), CopyPasteRule())}


@dataclass(frozen=True)
class Ledger:
    """One student's violation counts in one room."""

    student_id: str
    counts: Mapping[ViolationType, int] = field(default_factory=dict)
    last_flagged_at: datetime | None = None
    last_at: Mapping[ViolationType, datetime] = field(default_factory=dict)  # newest violation of each kind

    def count(self, violation: ViolationType) -> int:
        return int(self.counts.get(violation, 0))

    def last(self, violation: ViolationType) -> datetime | None:
        return self.last_at.get(violation)

    @classmethod
    def empty(cls, student_id: str) -> "Ledger":
        return cls(student_id=student_id)


@dataclass(frozen=True)
class Breach:
    type: ViolationType
    reason: str


@dataclass(frozen=True)
class Assessment:
    limits: Mapping[ViolationType, int]
    breaches: tuple[Breach, ...] = ()

    @property
    def blocked(self) -> bool:
        return bool(self.breaches)

    def reason_for(self, preferred: ViolationType) -> str:
        """The reported kind's breach explains the block first; otherwise any breach."""
        for breach in self.breaches:
            if breach.type is preferred:
                return breach.reason
        return self.breaches[0].reason if self.breaches else ""


def assess(ledger: Ledger, policy: ProctoringPolicy,
           rules: Mapping[ViolationType, ViolationRule] = RULES, *,
           reported: ViolationType | None = None) -> Assessment:
    """Blocked when a kind's count has reached its limit.

    With ``reported`` only that kind can block (a report of one kind never blocks
    for another kind's count), and every kind is assessed whatever the room's
    settings say: the browser only reports what the room enforces, as the
    original product did.
    """
    limits = {kind: rule.limit(policy) for kind, rule in rules.items()}
    kinds = [reported] if reported is not None else [k for k, rule in rules.items() if rule.enforced(policy)]
    breaches = tuple(Breach(kind, rules[kind].reason(limits[kind])) for kind in kinds
                     if ledger.count(kind) >= limits[kind])
    return Assessment(limits=limits, breaches=breaches)


@dataclass(frozen=True)
class ReportOutcome:
    counted: bool
    ledger: Ledger
    assessment: Assessment
    reported: ViolationType

    @property
    def blocked(self) -> bool:
        return self.assessment.blocked

    @property
    def blocked_reason(self) -> str:
        return self.assessment.reason_for(self.reported)
