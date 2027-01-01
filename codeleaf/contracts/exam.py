"""Read access to exams for collaborating services. Provided by ``services.exam``.

Used by proctoring (policy, participant checks), notification (results,
mentor contact), media (who may upload/view question images) and admin.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol


@dataclass(frozen=True)
class ExamSummary:
    room_id: str
    title: str
    mentor_id: str
    status: str                     # "waiting" | "live" | "ended"
    timed: bool
    duration_minutes: int
    created_at: datetime | None = None
    scheduled_start_at: datetime | None = None
    started_at: datetime | None = None
    ended_at: datetime | None = None
    participant_count: int = 0
    question_count: int = 0
    total_marks: float = 0.0
    question_types: tuple[str, ...] = ()   # e.g. ("mcq", "coding")
    languages: tuple[str, ...] = ()        # languages allowed by coding questions


@dataclass(frozen=True)
class ProctoringPolicy:
    fullscreen_required: bool
    block_copy_paste: bool
    max_fullscreen_exits: int
    max_copy_paste_attempts: int
    strict: bool = False   # one strict violation (tab switch, screenshot, ...) removes the student


@dataclass(frozen=True)
class ParticipantRef:
    student_id: str
    account_id: str
    name: str
    roll_no: str
    finished: bool = False
    kicked: bool = False


@dataclass(frozen=True)
class ResultRow:
    rank: int
    student_id: str
    name: str
    roll_no: str
    branch: str
    section: str
    score: float
    answered: int
    correct: int
    finished: bool
    removed_reason: str = ""
    fullscreen_exits: int = 0
    copy_paste_attempts: int = 0


@dataclass(frozen=True)
class ExamResults:
    summary: ExamSummary
    max_score: float
    question_count: int
    rows: list[ResultRow] = field(default_factory=list)


class ExamDirectory(Protocol):
    def summary(self, room_id: str) -> ExamSummary | None: ...

    def proctoring_policy(self, room_id: str) -> ProctoringPolicy | None: ...

    def participant(self, room_id: str, student_id: str) -> ParticipantRef | None: ...

    def is_mentor(self, room_id: str, user_id: str) -> bool: ...

    def is_participant_account(self, room_id: str, user_id: str) -> bool: ...

    def results(self, room_id: str) -> ExamResults | None: ...


class ExamAdmin(Protocol):
    def list_exams(self, *, status: str = "", before: datetime | None = None, limit: int = 50) -> list[dict[str, Any]]: ...

    def exam_detail(self, room_id: str, *, page: int = 1, limit: int = 100, query: str = "") -> dict[str, Any] | None: ...

    def force_end(self, room_id: str, *, actor: str) -> dict[str, Any]: ...

    def purge(self, room_id: str, *, actor: str) -> None: ...

    def exams_of_user(self, user_id: str) -> dict[str, list[dict[str, Any]]]:
        """{"hosted": [...], "joined": [...]} for the admin user page."""

    def stats(self) -> dict[str, int]: ...

    def exam_paper(self, room_id: str) -> dict[str, Any] | None:
        """The paper as the mentor sees it, for the console's drawer:
        ``{"paperVersion", "questions": [...], "datasets": [{..., "sample": [...]}], "paperAudit": [...],
        "mediaIds": [...]}``; None when the exam does not exist."""


#: ``state`` values of :meth:`ExamOperations.participants`; "flagged" has at least one proctoring violation.
PARTICIPANT_STATES = ("active", "finished", "removed", "flagged")
PARTICIPANT_SORTS = ("score", "name", "roll", "joined")


class ExamOperations(Protocol):
    """Running somebody else's exam from the admin console, under the exam's own rules.

    Changes return the exam as in :meth:`ExamAdmin.list_exams` plus ``settings`` and ``schedule``. Errors are
    the exam's own (``EXAM_STARTED``, ``EXAM_ENDED``, ``PARTICIPANT_NOT_FOUND``...).
    """

    def exam(self, room_id: str) -> dict[str, Any]:
        """The exam's current state; raises ``NotFound``."""

    def rename(self, room_id: str, title: str) -> dict[str, Any]: ...

    def update_settings(self, room_id: str, changes: Mapping[str, Any]) -> dict[str, Any]:
        """``changes`` use the settings' snake_case names. What may change during the exam is limited."""

    def set_schedule(self, room_id: str, *, start_at: datetime | None, confirmed: bool,
                     tz_offset_minutes: int = 0, tz_label: str = "UTC") -> dict[str, Any]:
        """Before the exam only. ``start_at=None`` clears the schedule."""

    def start(self, room_id: str) -> dict[str, Any]:
        """Start now, whatever was scheduled. A running exam is left alone."""

    def extend(self, room_id: str, minutes: int) -> dict[str, Any]:
        """Add time to a timed exam that is running."""

    def set_locked(self, room_id: str, locked: bool) -> dict[str, Any]:
        """Locked: no new students; those inside go on."""

    def participants(self, room_id: str, *, state: str = "", query: str = "", sort: str = "score", page: int = 1,
                     limit: int = 100) -> dict[str, Any]:
        """``{"items", "total", "page", "limit", "totals"}``; each with progress, score and violations."""

    def submissions(self, room_id: str, student_id: str) -> dict[str, Any]:
        """``{"participant", "items": [...]}``: the student's latest answer and grade per question."""

    def results(self, room_id: str) -> dict[str, Any]:
        """``{"exam", "maxScore", "questionCount", "items": [ranked rows]}``."""

    def remove_participant(self, room_id: str, student_id: str, *, reason: str, keep_score: bool) -> dict[str, Any]: ...

    def reinstate_participant(self, room_id: str, student_id: str) -> dict[str, Any]:
        """Let a removed (or already submitted) student continue."""

    def submit_for(self, room_id: str, student_id: str) -> dict[str, Any]:
        """Submit a student's exam with the answers saved so far."""
