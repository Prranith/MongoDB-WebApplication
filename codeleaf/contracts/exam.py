"""Read access to exams for collaborating services. Provided by ``services.exam``.

Used by proctoring (policy, participant checks), notification (results,
mentor contact), media (who may upload/view question images) and admin.
"""

from __future__ import annotations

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
