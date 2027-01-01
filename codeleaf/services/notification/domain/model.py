"""Notification domain: what was sent about an exam, and the facts emails show."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import Enum


class NotificationKind(str, Enum):
    SCHEDULED = "scheduled"   # automatic start confirmed
    STARTED = "started"       # exam went live
    DETAILS = "details"       # mentor asked for the details again before any start
    RESULTS = "results"       # exam ended: results sheets


class DeliveryState(str, Enum):
    SENDING = "sending"
    SENT = "sent"
    FAILED = "failed"


@dataclass(frozen=True)
class DeliveryRecord:
    kind: NotificationKind
    state: DeliveryState
    sent_at: datetime | None = None
    error: str = ""
    updated_at: datetime | None = None


@dataclass(frozen=True)
class ExamFacts:
    room_id: str
    display_id: str
    title: str
    timed: bool
    duration_minutes: int
    question_count: int = 0
    total_marks: float = 0.0
    question_types: tuple[str, ...] = ()
    languages: tuple[str, ...] = ()
    fullscreen: bool = False
    max_fullscreen_exits: int = 0
    block_copy_paste: bool = False
    max_copy_paste: int = 0
    strict: bool = False
    scheduled_start_at: datetime | None = None
    started_at: datetime | None = None
    ended_at: datetime | None = None

    @property
    def proctored(self) -> bool:
        return self.fullscreen or self.block_copy_paste or self.strict


def mask_email(address: str) -> str:
    local, _, domain = (address or "").partition("@")
    if not domain:
        return ""
    return (local[:2] if len(local) > 2 else local[:1]) + "•••@" + domain
