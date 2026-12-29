"""Students in an exam: identity rules, admission and standing."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from enum import Enum

from codeleaf.common.errors import ValidationFailed
from codeleaf.services.exam.domain.errors import (
    AlreadySubmitted,
    ExamLocked,
    IdentityMismatch,
    ParticipantRemoved,
)

_NAME = re.compile(r"^[A-Za-z .'\-]+$")
_ROLL = re.compile(r"^[A-Z0-9-]{3,20}$")
_SECTION = re.compile(r"^[A-Z0-9-]{1,10}$")
_STUDENT_ID = re.compile(r"^[0-9a-f]{12}$")
REMOVED_BY_MENTOR = "Removed by mentor"
REMOVED_BY_ADMIN = "Removed by an administrator"


def is_student_id(value: str) -> bool:
    return bool(_STUDENT_ID.match(value or ""))


@dataclass(frozen=True)
class JoinForm:
    name: str
    roll_no: str
    branch: str
    section: str = "A"

    @classmethod
    def parse(cls, name: str, roll_no: str, branch: str, section: str | None = None) -> JoinForm:
        clean_name = " ".join((name or "").split())
        clean_roll = (roll_no or "").strip().upper()
        clean_branch = " ".join((branch or "").split()).upper()
        clean_section = (section or "A").strip().upper() or "A"
        if not 3 <= len(clean_name) <= 60:
            raise ValidationFailed("Full name must be between 3 and 60 characters")
        if not _NAME.match(clean_name):
            raise ValidationFailed("Full name can only contain letters, spaces, dots, hyphens or apostrophes")
        if not _ROLL.match(clean_roll):
            raise ValidationFailed("Roll number must be 3-20 letters, digits or '-'")
        if not clean_branch or len(clean_branch) > 60:
            raise ValidationFailed("Branch is required")
        if not _SECTION.match(clean_section):
            raise ValidationFailed("Section must be 1-10 letters, digits or '-'")
        return cls(clean_name, clean_roll, clean_branch, clean_section)


@dataclass(frozen=True)
class Removal:
    reason: str
    at: datetime
    keep_score: bool = False
    by: str = "mentor"   # "mentor" | "proctoring" | "self" | "admin"


@dataclass(frozen=True)
class Standing:
    """A student's position: derived from their latest graded submissions."""

    score: float = 0.0
    answered: int = 0
    correct: int = 0
    last_submission_at: datetime | None = None


@dataclass(frozen=True)
class Participant:
    room_id: str
    student_id: str
    account_id: str
    name: str
    roll_no: str
    branch: str
    section: str
    joined_at: datetime
    finished: bool = False
    finished_at: datetime | None = None
    removed: Removal | None = None
    standing: Standing = Standing()

    @property
    def counts_in_ranking(self) -> bool:
        """A student removed without keeping their score shows with score 0."""
        return self.removed is None or self.removed.keep_score

    @property
    def visible_score(self) -> float:
        return self.standing.score if self.counts_in_ranking else 0.0

    def matches(self, needle: str) -> bool:
        """Name or roll number contains ``needle`` (already stripped and lower-cased)."""
        return needle in self.name.lower() or needle in self.roll_no.lower()

    def require_active(self) -> None:
        """May still work on the paper (not removed, not finished)."""
        if self.removed is not None:
            raise ParticipantRemoved(self.removed.reason, self.removed.by)
        if self.finished:
            raise AlreadySubmitted()


class AdmissionKind(str, Enum):
    NEW_SEAT = "new_seat"
    REJOIN = "rejoin"


@dataclass(frozen=True)
class Admission:
    kind: AdmissionKind
    participant: Participant | None = None


class AdmissionPolicy:
    """Who may (re)enter an exam room. ``matches`` are the records sharing the
    form's roll number or the caller's account."""

    @staticmethod
    def decide(form: JoinForm, account_id: str, matches: list[Participant], *, locked: bool) -> Admission:
        existing: Participant | None = None
        for record in matches:
            if record.account_id == account_id:
                if record.removed is not None:
                    raise ParticipantRemoved(record.removed.reason, record.removed.by)
                if record.roll_no != form.roll_no:
                    raise IdentityMismatch("This account is already registered in this exam with another roll number")
                existing = record
        for record in matches:
            if record.roll_no == form.roll_no and record.account_id != account_id:
                if record.name.lower() != form.name.lower():
                    raise IdentityMismatch(
                        f"Roll number {form.roll_no} is already registered to {record.name} "
                        f"({record.branch} - Sec {record.section}). Impersonation is not allowed.")
                raise IdentityMismatch(f"Roll number {form.roll_no} is already registered from another account")
        if existing is None:
            if locked:
                raise ExamLocked()
            return Admission(AdmissionKind.NEW_SEAT)
        if existing.finished:
            raise AlreadySubmitted()
        return Admission(AdmissionKind.REJOIN, existing)
