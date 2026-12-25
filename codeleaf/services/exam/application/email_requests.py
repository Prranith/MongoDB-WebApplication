"""The mentor's manual "email me the exam details / resend the results" action.

The exam service does not send mail: it checks who is asking and whether the
email makes sense now, then publishes :class:`ExamEmailRequested`; the
notification service (when enabled) composes and sends it, and records the
delivery where ``GET /api/v1/notifications/exams/{id}`` reports it.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict, ValidationFailed
from codeleaf.common.events import EventBus
from codeleaf.common.ids import new_id
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ExamEmailRequested
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.domain.schedule import SchedulePolicy

EMAIL_KINDS = ("details", "results")


@dataclass(frozen=True)
class EmailRequest:
    room_id: str
    kind: str
    request_id: str
    requested_at: datetime


class ExamEmailRequests:
    def __init__(self, access: ExamAccess, events: EventBus, clock: Clock) -> None:
        self._access = access
        self._events = events
        self._clock = clock

    def request(self, room_id: str, principal: Principal, *, kind: str, tz_offset_minutes: int = 0,
                tz_label: str = "UTC") -> EmailRequest:
        if kind not in EMAIL_KINDS:
            raise ValidationFailed("kind must be 'details' or 'results'", details={"fields": {"kind": "unknown"}})
        exam = self._access.as_mentor(room_id, principal)
        if kind == "results" and exam.status is not ExamStatus.ENDED:
            raise Conflict("Results can be emailed once the exam has ended", code="EXAM_NOT_ENDED")
        request = EmailRequest(exam.room_id, kind, new_id(), self._clock.now())
        self._events.publish(ExamEmailRequested(
            room_id=exam.room_id, mentor_id=exam.mentor_id, kind=kind, request_id=request.request_id,
            tz_offset_minutes=SchedulePolicy.tz_offset(tz_offset_minutes), tz_label=SchedulePolicy.tz_label(tz_label)))
        return request
