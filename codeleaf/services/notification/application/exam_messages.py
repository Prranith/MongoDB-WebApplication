"""Builds the mentor's exam emails: looks up the exam and the mentor, then composes.

Raises :class:`NotificationSkipped` when the email cannot be built (exam,
results or mentor unknown, or the exam service is not available). The exam
service is reached only through :class:`ExamGateway`.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from codeleaf.common.clock import Clock
from codeleaf.contracts import room_ids
from codeleaf.contracts.exam import ExamSummary, ProctoringPolicy
from codeleaf.contracts.identity import UserDirectory
from codeleaf.contracts.notification import EmailMessage
from codeleaf.services.notification.application.composed import ComposedEmail
from codeleaf.services.notification.application.errors import NotificationSkipped
from codeleaf.services.notification.application.exam_details_email import ExamDetailsEmail
from codeleaf.services.notification.application.exam_gateway import ExamGateway
from codeleaf.services.notification.application.exam_results_email import ExamResultsEmail
from codeleaf.services.notification.application.ports import BrandAssets
from codeleaf.services.notification.domain.model import ExamFacts, NotificationKind
from codeleaf.services.notification.domain.time_format import Zone

__all__ = ["ExamMessageBuilder", "NotificationSkipped", "Recipient", "facts_of"]


@dataclass(frozen=True)
class Recipient:
    email: str
    name: str


class ExamMessageBuilder:
    def __init__(self, *, exams: ExamGateway, users: Callable[[], UserDirectory | None],
                 assets: BrandAssets, details_email: ExamDetailsEmail, results_email: ExamResultsEmail,
                 clock: Clock) -> None:
        self._exams = exams
        self._users = users
        self._assets = assets
        self._details = details_email
        self._results = results_email
        self._clock = clock

    def details(self, room_id: str, kind: NotificationKind, zone: Zone, *, mentor_id: str,
                summary: ExamSummary | None = None) -> EmailMessage:
        exams = self._exams.require()
        summary = summary or exams.summary(room_id)
        if summary is None:
            raise NotificationSkipped("exam not found")
        recipient = self._mentor(mentor_id or summary.mentor_id)
        facts = facts_of(summary, exams.proctoring_policy(room_id))
        composed = self._details.compose(kind, facts, mentor_name=recipient.name, zone=zone, now=self._clock.now())
        return self._message(recipient, composed)

    def results(self, room_id: str, mentor_id: str, *, ended_at: datetime) -> EmailMessage:
        """``ended_at`` is used when the results do not carry the exam's end time."""
        exams = self._exams.require()
        results = exams.results(room_id)
        if results is None:
            raise NotificationSkipped("results not found")
        recipient = self._mentor(mentor_id or results.summary.mentor_id)
        facts = facts_of(results.summary, exams.proctoring_policy(room_id))
        composed = self._results.compose(facts, results, mentor_name=recipient.name,
                                         ended_at=results.summary.ended_at or ended_at)
        return self._message(recipient, composed)

    def _mentor(self, mentor_id: str) -> Recipient:
        users = self._users()
        user = users.get(mentor_id) if users is not None and mentor_id else None
        if user is None or not user.email:
            raise NotificationSkipped("mentor email unknown")
        return Recipient(email=user.email, name=user.name)

    def _message(self, recipient: Recipient, composed: ComposedEmail) -> EmailMessage:
        return EmailMessage(to=(recipient.email,), subject=composed.subject, text=composed.text, html=composed.html,
                            attachments=composed.attachments, inline_images=self._assets.inline_images())


def facts_of(summary: ExamSummary, policy: ProctoringPolicy | None) -> ExamFacts:
    room_id = room_ids.normalize(summary.room_id)
    return ExamFacts(
        room_id=room_id, display_id=room_ids.display(room_id), title=(summary.title or "Untitled assessment").strip(),
        timed=summary.timed, duration_minutes=summary.duration_minutes, question_count=summary.question_count,
        total_marks=summary.total_marks, question_types=tuple(summary.question_types),
        languages=tuple(summary.languages),
        fullscreen=bool(policy and policy.fullscreen_required),
        max_fullscreen_exits=policy.max_fullscreen_exits if policy else 0,
        block_copy_paste=bool(policy and policy.block_copy_paste),
        max_copy_paste=policy.max_copy_paste_attempts if policy else 0, strict=bool(policy and policy.strict),
        scheduled_start_at=summary.scheduled_start_at, started_at=summary.started_at, ended_at=summary.ended_at)
