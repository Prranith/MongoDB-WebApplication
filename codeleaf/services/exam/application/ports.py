"""What the exam use cases need from the outside world (implemented in infrastructure).

The ports are small role interfaces (Interface Segregation): each use case
depends only on the roles it actually calls, and one adapter may play several
roles over the same collection.

Exam document roles
    :class:`ExamReader`        load one exam (every reader of the aggregate)
    :class:`ExamTransitions`   waiting -> live -> ended, and the join lock (lifecycle)
    :class:`ExamEditor`        create the exam and save its rules, schedule, paper (authoring)
    :class:`DatasetLinks`      attach / detach dataset metadata on the exam (datasets)
    :class:`TimerBookings`     remember the booked wake-up call (timer)
    :class:`SettlementBookings` move the booked second settlement of an ended exam (settlement)
    :class:`SeatLedger`        atomic seat accounting against the capacity (joining)
    :class:`ExamCatalog`       read-side lists and counts (mentor's list, operators)

Participant roles
    :class:`ParticipantLookup`    find one student (access checks, admission, grading)
    :class:`ParticipantStore`     admission and exits: the write path of a participant record
    :class:`StandingWriter`       store recomputed scores (grading, settlement)
    :class:`RoomRoster`           per-room lists and counts (roster, leaderboard, archive)
    :class:`ParticipantAccounts`  cross-room, per-account queries and account unlinking

Outside-service roles (each a subset of a contract, so the use case names only what it calls)
    :class:`AnswerGrader`      judge one answer (the ``exam.grade`` job)
    :class:`SandboxRunner`     run code and compare outputs (the ``exam.run`` job)
    :class:`ViolationCounter`  proctoring counts for a set of students (roster, leaderboard, results)

Status guards
    Every conditional write that depends on the exam's status takes the allowed
    statuses from :class:`~codeleaf.services.exam.domain.lifecycle.Lifecycle`,
    so the state table stays the single source of the status rules.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any, Protocol

from codeleaf.contracts.assessment import AnswerGrader, SandboxRunner  # noqa: F401 - re-exported role ports
from codeleaf.contracts.proctoring import ViolationCounts
from codeleaf.services.exam.domain.datasets import AnswerKey, Dataset, DatasetMeta
from codeleaf.services.exam.domain.exam import Exam, TimerBooking
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.domain.paper import Paper
from codeleaf.services.exam.domain.participant import Participant, Removal, Standing
from codeleaf.services.exam.domain.schedule import Schedule
from codeleaf.services.exam.domain.settings import ExamSettings
from codeleaf.services.exam.domain.submission import GradedAttempt, SubmissionRecord, SubmittedAnswer

# Exams --------------------------------------------------------------------------------


class ExamReader(Protocol):
    """Loads one exam aggregate by room number."""

    def get(self, room_id: str) -> Exam | None: ...

    def exists(self, room_id: str) -> bool: ...


class ExamTransitions(Protocol):
    """Lifecycle writes. Each is a conditional update: exactly one caller wins."""

    def start(self, room_id: str, *, started_at: datetime, auto: bool, clear_schedule: bool,
              from_statuses: tuple[ExamStatus, ...]) -> bool:
        """-> live, exactly once. ``auto`` also requires a confirmed, due schedule."""

    def end(self, room_id: str, *, ended_at: datetime, reason: str, settle_at: datetime,
            from_statuses: tuple[ExamStatus, ...]) -> bool:
        """-> ended (and locked), exactly once. ``settle_at`` books the second settlement."""

    def set_locked(self, room_id: str, locked: bool, *, allowed_statuses: tuple[ExamStatus, ...]) -> bool:
        """Refused (False) unless the exam is in one of ``allowed_statuses``."""


class ExamEditor(Protocol):
    """Creating an exam and saving the parts its mentor edits."""

    def insert(self, exam: Exam, *, expire_at: datetime) -> bool:
        """False when the room id is already taken."""

    def save_title(self, room_id: str, title: str) -> bool: ...

    def save_settings(self, room_id: str, settings: ExamSettings, *,
                      allowed_statuses: tuple[ExamStatus, ...]) -> bool: ...

    def save_schedule(self, room_id: str, schedule: Schedule | None, *,
                      allowed_statuses: tuple[ExamStatus, ...]) -> bool:
        """Refused (False) unless the exam is in one of ``allowed_statuses``."""

    def save_paper(self, room_id: str, paper: Paper, *, unconfirm_schedule: bool,
                   allowed_statuses: tuple[ExamStatus, ...]) -> bool:
        """Refused (False) unless the exam is in one of ``allowed_statuses``."""


class DatasetLinks(Protocol):
    """The dataset metadata listed on the exam document (the documents live in :class:`DatasetRepository`)."""

    def add_dataset(self, room_id: str, meta: DatasetMeta, *, max_count: int) -> bool:
        """False when the exam is full or already has a dataset with this collection name."""

    def remove_dataset(self, room_id: str, dataset_id: str) -> bool: ...


class TimerBookings(Protocol):
    """Where the booked wake-up call of a timed exam is remembered."""

    def set_timer(self, room_id: str, booking: TimerBooking | None) -> None: ...


class SettlementBookings(Protocol):
    """When an ended exam is to be settled again (booked by :meth:`ExamTransitions.end`)."""

    def rebook(self, room_id: str, booked: datetime, at: datetime | None) -> bool:
        """Move the booking from ``booked`` to ``at`` (None: done). False when another instance moved it first."""


class SeatLedger(Protocol):
    """Seat accounting: concurrent joins can never exceed the capacity."""

    def claim_seat(self, room_id: str, capacity: int) -> bool:
        """Take one seat atomically; False when the room is full."""

    def release_seat(self, room_id: str) -> None:
        """Give back a seat claimed by a join that then lost a race."""


class ExamCatalog(Protocol):
    """Read-side lists and counts over many exams (summaries: no paper audit)."""

    def list(self, *, status: str = "", before: datetime | None = None, limit: int = 50) -> list[Exam]: ...

    def hosted_by(self, user_id: str, *, limit: int = 200) -> list[Exam]: ...

    def hosted_page(self, user_id: str, *, statuses: tuple[str, ...] = (), limit: int = 20,
                    before: tuple[datetime, str] | None = None) -> list[Exam]:
        """A mentor's exams, newest first; ``before`` is the (createdAt, roomId) of the previous page's last row."""

    def count_hosted(self, user_id: str, *, statuses: tuple[str, ...] = ()) -> int: ...

    def count_by_status(self) -> dict[str, int]: ...


# Participants -------------------------------------------------------------------------


class ParticipantLookup(Protocol):
    """Finds one student of a room."""

    def get(self, room_id: str, student_id: str) -> Participant | None: ...

    def by_account(self, room_id: str, account_id: str) -> Participant | None: ...

    def matching(self, room_id: str, *, roll_no: str, account_id: str) -> list[Participant]:
        """Records holding this roll number or this account (what admission decides on)."""


class ParticipantStore(Protocol):
    """Admission and exits: the write path of a participant record."""

    def insert(self, participant: Participant, *, expire_at: datetime) -> bool:
        """False when the account or the roll number is already in the room."""

    def update_profile(self, room_id: str, student_id: str, *, name: str, branch: str, section: str) -> None: ...

    def mark_finished(self, room_id: str, student_id: str, at: datetime) -> bool:
        """False when already finished (idempotent)."""

    def remove(self, room_id: str, student_id: str, removal: Removal, *, finish: bool) -> bool: ...

    def reinstate(self, room_id: str, student_id: str, standing: Standing) -> bool: ...


class StandingWriter(Protocol):
    """Stores recomputed scores (the only participant write grading makes)."""

    def set_standings(self, room_id: str, standings: Mapping[str, Standing]) -> None:
        """By student id, in one call to the database."""


class RoomRoster(Protocol):
    """Lists and counts of one room's participants."""

    def count(self, room_id: str) -> int: ...

    def recent(self, room_id: str, limit: int) -> list[Participant]:
        """The latest arrivals, oldest first."""

    def page(self, room_id: str, *, limit: int, after: tuple[datetime, str] | None = None,
             state: str = "") -> list[Participant]:
        """By arrival; ``state``: "" | "active" | "finished" | "removed"."""

    def all(self, room_id: str) -> list[Participant]: ...


class ParticipantAccounts(Protocol):
    """Cross-room operations keyed by account (operators, account deletion)."""

    def of_account(self, account_id: str, *, limit: int = 200) -> list[Participant]: ...

    def count_all(self) -> int: ...

    def unlink_account(self, account_id: str) -> int:
        """Detach the account from every record it holds; returns how many."""


# Per-room child collections ------------------------------------------------------------


class SubmissionRepository(Protocol):
    def get(self, room_id: str, student_id: str, question_id: str) -> SubmissionRecord | None: ...

    def save_draft(self, room_id: str, student_id: str, question_id: str, question_type: str,
                   answer: SubmittedAnswer, *, at: datetime, expire_at: datetime) -> None: ...

    def record_grade(self, room_id: str, student_id: str, question_id: str, question_type: str,
                     answer: SubmittedAnswer, graded: GradedAttempt, *, at: datetime, expire_at: datetime,
                     handed_in_at: datetime | None = None) -> None:
        """Does nothing when the graded answer on record was handed in after ``handed_in_at``; a draft saved after
        it stays the stored answer."""

    def for_student(self, room_id: str, student_id: str) -> list[SubmissionRecord]: ...

    def record_choices(self, records: list[SubmissionRecord]) -> None:
        """Store ``graded`` and ``submitted_at`` of existing records; the saved answers stay as they are."""

    def for_room(self, room_id: str) -> list[SubmissionRecord]: ...

    def outcomes(self, room_id: str) -> list[SubmissionRecord]:
        """Like ``for_room`` without the code and query texts, for scoring a whole room."""


class RevealBudgetRepository(Protocol):
    def reserve(self, room_id: str, student_id: str, question_id: str, *, limit: int, expire_at: datetime) -> bool:
        """Atomically take one reveal if fewer than ``limit`` were used."""

    def refund(self, room_id: str, student_id: str, question_id: str) -> None: ...

    def used(self, room_id: str, student_id: str, question_id: str) -> int: ...


class DatasetRepository(Protocol):
    def insert(self, room_id: str, dataset: Dataset, *, expire_at: datetime) -> None: ...

    def get(self, room_id: str, dataset_id: str) -> Dataset | None: ...

    def many(self, room_id: str, dataset_ids: list[str]) -> list[Dataset]: ...

    def delete(self, room_id: str, dataset_id: str) -> None: ...


class AnswerKeyRepository(Protocol):
    def put(self, room_id: str, key: AnswerKey, *, expire_at: datetime) -> None: ...

    def get(self, room_id: str, question_id: str) -> AnswerKey | None: ...

    def for_room(self, room_id: str) -> dict[str, AnswerKey]: ...

    def delete(self, room_id: str, question_ids: list[str]) -> None: ...


class RoomDataStore(Protocol):
    """Operations over every collection a room owns."""

    def extend_retention(self, room_id: str, expire_at: datetime) -> None: ...

    def delete_room(self, room_id: str) -> None:
        """Children first, the exam document (the owner's anchor) last."""


# Outside services ------------------------------------------------------------------------


class TimerScheduler(Protocol):
    @property
    def configured(self) -> bool: ...

    def publish(self, room_id: str, deadline: int, delay_seconds: int) -> str:
        """Book a delayed call to the timer webhook; returns the message id."""


class SignatureVerifier(Protocol):
    def verify(self, token: str, body: bytes) -> bool: ...


# The grading roles exam uses (``AnswerGrader``, ``SandboxRunner``) are the
# role protocols of ``contracts.assessment.Grader``, imported above.


class ViolationCounter(Protocol):
    """Proctoring counts for some students of a room; empty when proctoring is off."""

    def counts_for(self, room_id: str, student_ids: list[str]) -> dict[str, ViolationCounts]: ...


JsonDict = dict[str, Any]
