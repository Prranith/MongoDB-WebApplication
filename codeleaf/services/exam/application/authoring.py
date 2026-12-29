"""Setting an exam up: creating it, its rules and its schedule.

The paper is edited by :class:`~.paper_editing.PaperEditor`; discarding and
purging belong to :class:`~.removal.ExamRemoval`.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict, ServiceUnavailable, ValidationFailed
from codeleaf.common.events import EventBus
from codeleaf.common.ids import new_id
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ExamScheduled
from codeleaf.contracts.room_ids import RoomIdRegistry, RoomKind, normalize
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.ports import ExamEditor
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.application.timer import ExamTimer
from codeleaf.services.exam.domain.errors import ExamEndedError, ExamNotLiveError
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus, Lifecycle, Operation
from codeleaf.services.exam.domain.paper import Paper
from codeleaf.services.exam.domain.schedule import Schedule, SchedulePolicy
from codeleaf.services.exam.domain.settings import LIVE_EDITABLE, ExamSettings, extended

_ALLOCATION_ATTEMPTS = 5
MAX_TITLE = 120


@dataclass(frozen=True)
class ScheduleRequest:
    start_at: Any                 # epoch seconds/ms, ISO-8601, or None to clear
    confirmed: bool = False
    tz_offset_minutes: int = 0
    tz_label: str = "UTC"

    def to_schedule(self, now: datetime, *, confirmed: bool | None = None) -> Schedule | None:
        """The normalised :class:`Schedule` (Factory Method); None when no start is given.

        ``confirmed`` overrides the request's own flag (a new exam starts unconfirmed).
        """
        start = SchedulePolicy.parse_start(self.start_at, now)
        if not start:
            return None
        return Schedule(start, bool(self.confirmed if confirmed is None else confirmed),
                        SchedulePolicy.tz_offset(self.tz_offset_minutes), SchedulePolicy.tz_label(self.tz_label))


def _title(raw: str) -> str:
    title = " ".join((raw or "").split())
    if not 1 <= len(title) <= MAX_TITLE:
        raise ValidationFailed(f"Title must be 1-{MAX_TITLE} characters", details={"field": "title"})
    return title


class ExamAuthoring:
    """Creates exams (on a reserved or freshly allocated number) and saves their rules and schedule."""

    def __init__(self, editor: ExamEditor, access: ExamAccess, registry: RoomIdRegistry, timer: ExamTimer,
                 retention: RetentionKeeper, clock: Clock, events: EventBus) -> None:
        self._editor = editor
        self._access = access
        self._registry = registry
        self._timer = timer
        self._retention = retention
        self._clock = clock
        self._events = events

    # Creation ---------------------------------------------------------------
    def create(self, principal: Principal, *, title: str, settings: Mapping[str, Any] | None = None,
               room_id: str = "", reservation_token: str = "", schedule: ScheduleRequest | None = None) -> Exam:
        clean_title = _title(title)
        now = self._clock.now()
        draft = Exam(room_id="", title=clean_title, mentor_id=principal.user_id,
                     settings=ExamSettings.create(settings), paper=Paper(version=new_id()), created_at=now,
                     schedule=schedule.to_schedule(now, confirmed=False) if schedule else None)
        exam = self._insert(draft, normalize(room_id), reservation_token)
        self._timer.sync(exam)
        return exam

    def _insert(self, draft: Exam, requested: str, token: str) -> Exam:
        if requested and token:
            self._registry.redeem(RoomKind.EXAM, requested, token)
            exam = replace(draft, room_id=requested)
            if not self._editor.insert(exam, expire_at=self._retention.expire_at(exam)):
                raise Conflict("This room number is already in use", code="ROOM_ID_TAKEN")
            return exam
        for _ in range(_ALLOCATION_ATTEMPTS):
            exam = replace(draft, room_id=self._registry.allocate(RoomKind.EXAM))
            if self._editor.insert(exam, expire_at=self._retention.expire_at(exam)):
                return exam
        raise ServiceUnavailable("Could not allocate an exam room number; please try again")

    # Rules ------------------------------------------------------------------
    def rename(self, room_id: str, principal: Principal, title: str) -> Exam:
        exam = self._access.as_mentor(room_id, principal)
        self._editor.save_title(exam.room_id, _title(title))
        return self._access.exam(exam.room_id)

    def extend(self, room_id: str, principal: Principal, minutes: int) -> Exam:
        """Add time to a timed exam that is running; the booked end moves with it."""
        exam = self._access.as_mentor(room_id, principal)
        if exam.status is not ExamStatus.LIVE:
            raise ExamEndedError() if exam.status is ExamStatus.ENDED else ExamNotLiveError()
        if not exam.settings.timed:
            raise Conflict("This exam has no time limit to extend", code="EXAM_NOT_TIMED")
        if not self._editor.save_settings(exam.room_id, extended(exam.settings, minutes),
                                          allowed_statuses=(ExamStatus.LIVE,)):
            raise ExamEndedError()
        exam = self._access.exam(exam.room_id)
        self._timer.sync(exam)
        self._retention.touch(exam, force=True)
        return exam

    def update_settings(self, room_id: str, principal: Principal, changes: Mapping[str, Any]) -> Exam:
        exam = self._access.as_mentor(room_id, principal)
        settings = exam.settings.apply(changes, exam.status)
        requested = {name for name, value in changes.items() if value is not None}
        allowed = (ExamStatus.WAITING, ExamStatus.LIVE) if requested <= LIVE_EDITABLE else (ExamStatus.WAITING,)
        if not self._editor.save_settings(exam.room_id, settings, allowed_statuses=allowed):
            current = self._access.exam(exam.room_id)
            current.settings.apply(changes, current.status)  # raises the reason
            raise Conflict("The exam changed meanwhile; please try again")
        exam = self._access.exam(exam.room_id)
        self._timer.sync(exam)
        self._retention.touch(exam, force=True)
        return exam

    # Schedule ---------------------------------------------------------------
    def set_schedule(self, room_id: str, principal: Principal, request: ScheduleRequest) -> Exam:
        exam = self._access.as_mentor(room_id, principal)
        exam.require(Operation.SCHEDULE)
        schedule = request.to_schedule(self._clock.now())
        if not self._editor.save_schedule(exam.room_id, schedule,
                                          allowed_statuses=Lifecycle.permitted(Operation.SCHEDULE)):
            self._access.exam(exam.room_id).require(Operation.SCHEDULE)
        exam = self._access.exam(exam.room_id)
        if schedule is not None and schedule.confirmed:
            self._events.publish(ExamScheduled(room_id=exam.room_id, mentor_id=exam.mentor_id,
                                               scheduled_start_at=schedule.start_at,
                                               tz_offset_minutes=schedule.tz_offset_minutes,
                                               tz_label=schedule.tz_label))
        self._timer.sync(exam)
        self._retention.touch(exam, force=True)
        return exam
