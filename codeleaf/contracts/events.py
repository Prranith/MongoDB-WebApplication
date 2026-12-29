"""Domain events: facts one service announces and others may react to.

Publishers do not know their subscribers. Typical reactions:

* ``UserDeleted``            -> identity-owned data elsewhere is anonymised/removed
* ``ExamScheduled/Started``  -> notification emails the mentor
* ``ExamEnded``              -> notification emails results
* ``ExamEmailRequested``     -> notification sends the requested exam email now (mentor's manual action)
* ``ExamPurged``             -> media and proctoring delete the room's data
* ``ViolationLimitReached``  -> exam removes the student from the exam
* ``MongoQueryExecuted`` / ``CollectionSchemaViewed`` -> analytics counters
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from codeleaf.common.events import DomainEvent


# Identity -----------------------------------------------------------------
@dataclass(frozen=True, kw_only=True)
class UserRegistered(DomainEvent):
    user_id: str
    email: str
    name: str


@dataclass(frozen=True, kw_only=True)
class UserDeleted(DomainEvent):
    user_id: str
    email: str = ""  # so that records keyed by it can be erased; never keep it


# Exam ---------------------------------------------------------------------
@dataclass(frozen=True, kw_only=True)
class ExamScheduled(DomainEvent):
    room_id: str
    mentor_id: str
    scheduled_start_at: datetime
    tz_offset_minutes: int = 0
    tz_label: str = "UTC"


@dataclass(frozen=True, kw_only=True)
class ExamStarted(DomainEvent):
    room_id: str
    mentor_id: str
    started_at: datetime
    tz_offset_minutes: int = 0
    tz_label: str = "UTC"


@dataclass(frozen=True, kw_only=True)
class ExamEnded(DomainEvent):
    room_id: str
    mentor_id: str
    ended_at: datetime
    reason: str  # "manual" | "timer" | "admin"


@dataclass(frozen=True, kw_only=True)
class ExamEmailRequested(DomainEvent):
    """The exam's mentor asked for an exam email now (a command for whoever sends exam mail).

    ``kind``: "details" (the details email matching the exam's state) or
    "results" (the results sheets again; only for ended exams). Handlers send
    it even if that email went out before and record the delivery under
    ``request_id``; nothing is returned to the publisher.
    """
    room_id: str
    mentor_id: str
    kind: str  # "details" | "results"
    request_id: str
    tz_offset_minutes: int = 0
    tz_label: str = "UTC"


@dataclass(frozen=True, kw_only=True)
class ExamPurged(DomainEvent):
    room_id: str


@dataclass(frozen=True, kw_only=True)
class ParticipantReinstated(DomainEvent):
    room_id: str
    student_id: str


# Proctoring ---------------------------------------------------------------
@dataclass(frozen=True, kw_only=True)
class ViolationLimitReached(DomainEvent):
    room_id: str
    student_id: str
    violation_type: str  # "fullscreen_exit" | "copy_paste"
    reason: str


# Meeting ------------------------------------------------------------------
@dataclass(frozen=True, kw_only=True)
class MeetingClosed(DomainEvent):
    room_id: str


# Playgrounds --------------------------------------------------------------
@dataclass(frozen=True, kw_only=True)
class MongoQueryExecuted(DomainEvent):
    collections: tuple[str, ...]
    ok: bool


@dataclass(frozen=True, kw_only=True)
class CollectionSchemaViewed(DomainEvent):
    collection: str


@dataclass(frozen=True, kw_only=True)
class CodeExecuted(DomainEvent):
    language: str
    cases: int
    ok: bool
