"""Exam emails for mentors, triggered by exam events or on request.

Event-driven sends happen at most once per (room, kind): the log is claimed
before sending and released on failure so a later trigger can retry. Failures
are logged and recorded, never raised to the publisher (ending an exam must
not fail because of email).

Building a message is :mod:`exam_messages`; sending it and keeping the log is
:mod:`tracked_delivery`. This module only decides which email, and when.

Requested sends (``ExamEmailRequested`` from the exam's manual email action, or
the resend endpoint) are forced: they go out even if that email was sent before.
"""

from __future__ import annotations

from codeleaf.common.clock import Clock
from codeleaf.common.errors import UpstreamFailed
from codeleaf.common.logging import get_logger
from codeleaf.contracts import room_ids
from codeleaf.contracts.events import ExamEmailRequested, ExamEnded, ExamScheduled, ExamStarted
from codeleaf.contracts.exam import ExamSummary
from codeleaf.services.notification.application.errors import NotificationSkipped
from codeleaf.services.notification.application.exam_gateway import ExamGateway
from codeleaf.services.notification.application.exam_messages import ExamMessageBuilder
from codeleaf.services.notification.application.tracked_delivery import (
    MessageFactory,
    SendReport,
    TrackedDelivery,
    error_text,
)
from codeleaf.services.notification.domain.model import DeliveryRecord, NotificationKind
from codeleaf.services.notification.domain.time_format import Zone

log = get_logger(__name__)


class ExamNotificationService:
    """Decides which exam email to send and when; building and delivering are delegated."""

    def __init__(self, *, messages: ExamMessageBuilder, delivery: TrackedDelivery,
                 exams: ExamGateway, clock: Clock) -> None:
        self._messages = messages
        self._delivery = delivery
        self._exams = exams
        self._clock = clock

    # Event reactions ------------------------------------------------------
    def on_scheduled(self, event: ExamScheduled) -> None:
        zone = Zone.of(event.tz_offset_minutes, event.tz_label)
        self._delivery.send_once(event.room_id, NotificationKind.SCHEDULED,
                                 str(int(event.scheduled_start_at.timestamp())),
                                 lambda: self._messages.details(event.room_id, NotificationKind.SCHEDULED, zone,
                                                                mentor_id=event.mentor_id))

    def on_started(self, event: ExamStarted) -> None:
        zone = Zone.of(event.tz_offset_minutes, event.tz_label)
        self._delivery.send_once(event.room_id, NotificationKind.STARTED, str(int(event.started_at.timestamp())),
                                 lambda: self._messages.details(event.room_id, NotificationKind.STARTED, zone,
                                                                mentor_id=event.mentor_id))

    def on_ended(self, event: ExamEnded) -> None:
        self._delivery.send_once(event.room_id, NotificationKind.RESULTS, "",
                                 lambda: self._messages.results(event.room_id, event.mentor_id,
                                                                ended_at=event.ended_at))

    def on_email_requested(self, event: ExamEmailRequested) -> None:
        """The mentor's manual action: send now; the outcome is recorded for the status endpoint."""
        room_id = room_ids.normalize(event.room_id)
        try:
            summary = self._exams.require().summary(room_id)
            if summary is None or summary.mentor_id != event.mentor_id:
                raise NotificationSkipped("exam not found")
            kind, build = self._requested(summary, event)
            self._delivery.send_forced(room_id, kind, f"request:{event.request_id}", build)
        except (NotificationSkipped, UpstreamFailed) as exc:
            log.warning("requested_exam_email_failed", room_id=room_id, kind=event.kind, error=error_text(exc))
        except Exception:  # noqa: BLE001 - never break the publisher
            log.exception("requested_exam_email_crashed", room_id=room_id, kind=event.kind)

    def _requested(self, summary: ExamSummary,
                   event: ExamEmailRequested) -> tuple[NotificationKind, MessageFactory]:
        if event.kind == "results":
            if summary.status != "ended":
                raise NotificationSkipped("the exam has not ended")
            return NotificationKind.RESULTS, lambda: self._messages.results(
                summary.room_id, summary.mentor_id, ended_at=summary.ended_at or self._clock.now())
        kind = _details_kind_for(summary)
        zone = Zone.of(event.tz_offset_minutes, event.tz_label)
        return kind, lambda: self._messages.details(summary.room_id, kind, zone, mentor_id=summary.mentor_id,
                                                    summary=summary)

    # Mentor requests --------------------------------------------------------
    def status(self, raw_room_id: str, user_id: str) -> dict[NotificationKind, DeliveryRecord | None]:
        return self._delivery.statuses(self._authorize(raw_room_id, user_id).room_id)

    def resend_details(self, raw_room_id: str, user_id: str, zone: Zone) -> SendReport:
        """Send the details email again now (force). Raises UpstreamFailed if delivery fails."""
        summary = self._authorize(raw_room_id, user_id)
        kind = _details_kind_for(summary)
        event_key = f"manual:{int(self._clock.now().timestamp())}"
        return self._delivery.send_forced(summary.room_id, kind, event_key, lambda: self._messages.details(
            summary.room_id, kind, zone, mentor_id=summary.mentor_id, summary=summary))

    def _authorize(self, raw_room_id: str, user_id: str) -> ExamSummary:
        return self._exams.authorize_mentor(raw_room_id, user_id)


def _details_kind_for(summary: ExamSummary) -> NotificationKind:
    if summary.status != "waiting":
        return NotificationKind.STARTED
    if summary.scheduled_start_at is not None:
        return NotificationKind.SCHEDULED
    return NotificationKind.DETAILS
