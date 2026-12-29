"""The Exam aggregate: one exam room and the rules that only need its own state."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import Enum

from codeleaf.common.clock import utc_from_timestamp
from codeleaf.services.exam.domain.datasets import DatasetMeta
from codeleaf.services.exam.domain.errors import DatasetNotFound, ExamEndedError, ExamScheduledError, NotExamMentor
from codeleaf.services.exam.domain.lifecycle import ExamStatus, Lifecycle, Operation
from codeleaf.services.exam.domain.paper import Paper
from codeleaf.services.exam.domain.schedule import Schedule
from codeleaf.services.exam.domain.settings import ExamSettings

#: A timed exam closes this long after its time is up (late autosaves land).
GRACE_SECONDS = 120
#: QStash holds a delayed message for at most ~7 days: book in hops of 6.
MAX_HOP_SECONDS = 6 * 24 * 3600


@dataclass(frozen=True)
class TimerBooking:
    deadline: int        # epoch seconds the booked wake-up is for
    hop_at: int          # when the booked message arrives (== deadline for the final hop)
    message_id: str = ""


class StartKind(str, Enum):
    START = "start"
    ALREADY_LIVE = "already_live"


@dataclass(frozen=True)
class StartPlan:
    kind: StartKind
    started_at: datetime | None
    clear_schedule: bool = False


@dataclass(frozen=True)
class Exam:
    room_id: str
    title: str
    mentor_id: str
    settings: ExamSettings
    status: ExamStatus = ExamStatus.WAITING
    locked: bool = False
    schedule: Schedule | None = None
    started_at: datetime | None = None
    ended_at: datetime | None = None
    end_reason: str = ""
    paper: Paper = Paper()
    datasets: tuple[DatasetMeta, ...] = ()
    member_count: int = 0
    timer: TimerBooking | None = None
    settle_at: datetime | None = None   # ended: when its scores are settled again; None = final
    created_at: datetime | None = None

    # Identity and access ------------------------------------------------
    def is_mentor(self, user_id: str) -> bool:
        return bool(user_id) and user_id == self.mentor_id

    def require_mentor(self, user_id: str) -> Exam:
        if not self.is_mentor(user_id):
            raise NotExamMentor()
        return self

    @property
    def closed_to_new_students(self) -> bool:
        return self.locked or self.status is ExamStatus.ENDED

    def require(self, operation: Operation) -> None:
        Lifecycle.require(self.status, operation)

    def dataset(self, dataset_id: str) -> DatasetMeta:
        for meta in self.datasets:
            if meta.id == dataset_id:
                return meta
        raise DatasetNotFound()

    @property
    def dataset_ids(self) -> frozenset[str]:
        return frozenset(meta.id for meta in self.datasets)

    # Time ---------------------------------------------------------------
    @property
    def confirmed_schedule(self) -> Schedule | None:
        return self.schedule if self.schedule is not None and self.schedule.confirmed else None

    def deadline(self) -> int | None:
        """Epoch seconds at which a timed exam must be closed (end + grace)."""
        if not self.settings.timed:
            return None
        if self.status is ExamStatus.LIVE and self.started_at is not None:
            start = self.started_at
        elif self.status is ExamStatus.WAITING and self.confirmed_schedule is not None:
            start = self.confirmed_schedule.start_at
        else:
            return None
        return int(start.timestamp()) + self.settings.duration_minutes * 60 + GRACE_SECONDS

    def remaining_seconds(self, now: datetime) -> int | None:
        if self.status is not ExamStatus.LIVE or not self.settings.timed or self.started_at is None:
            return None
        end = self.started_at + timedelta(minutes=self.settings.duration_minutes)
        return max(0, int((end - now).total_seconds()))

    def auto_start_due(self, now: datetime) -> bool:
        schedule = self.confirmed_schedule
        return self.status is ExamStatus.WAITING and schedule is not None and schedule.is_due(now)

    def timer_expired(self, now: datetime) -> bool:
        deadline = self.deadline()
        return self.status is ExamStatus.LIVE and deadline is not None and now.timestamp() >= deadline

    def timer_end_time(self) -> datetime:
        """Recorded end of a timer-closed exam: the deadline without the grace."""
        return utc_from_timestamp((self.deadline() or 0) - GRACE_SECONDS)

    def retention_floor(self) -> datetime | None:
        """A scheduled exam is kept at least until it has run."""
        if self.status is ExamStatus.WAITING and self.schedule is not None:
            return self.schedule.start_at + timedelta(minutes=self.settings.duration_minutes)
        return None

    # Decisions ----------------------------------------------------------
    def plan_start(self, now: datetime, *, override_schedule: bool) -> StartPlan:
        """Start now, report it already runs, or refuse because of a pending schedule."""
        if self.status is ExamStatus.LIVE:
            return StartPlan(StartKind.ALREADY_LIVE, self.started_at)
        if self.status is ExamStatus.ENDED:
            raise ExamEndedError()
        pending = self.schedule is not None and not self.schedule.is_due(now)
        if pending and not override_schedule:
            raise ExamScheduledError(self.schedule.start_at)
        # Starting now always drops the schedule: overridden, or past and never confirmed.
        return StartPlan(StartKind.START, now, clear_schedule=self.schedule is not None)
