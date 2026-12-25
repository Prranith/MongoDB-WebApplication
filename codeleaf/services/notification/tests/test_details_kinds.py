"""Kind-specific behaviour of the details email comes from the KindCopy registry."""

from __future__ import annotations

from datetime import UTC, datetime

from codeleaf.common.clock import FrozenClock
from codeleaf.services.notification.application.exam_details_email import COPY, ExamDetailsEmail
from codeleaf.services.notification.application.links import AppLinks
from codeleaf.services.notification.domain.model import ExamFacts, NotificationKind
from codeleaf.services.notification.domain.time_format import Zone

NOW = datetime(2026, 3, 1, 10, 0, tzinfo=UTC)
START = datetime(2026, 3, 2, 4, 0, tzinfo=UTC)
FACTS = ExamFacts(room_id="12345678901", display_id="123 4567 8901", title="Midterm", timed=True,
                  duration_minutes=60, scheduled_start_at=START)


def _compose(kind: NotificationKind):
    links = AppLinks("https://codeleaf.example", "secret", FrozenClock(NOW.timestamp()))
    return ExamDetailsEmail(links).compose(kind, FACTS, mentor_name="Ada", zone=Zone(), now=NOW)


def test_details_email_has_no_attachment_and_no_calendar_link() -> None:
    email = _compose(NotificationKind.DETAILS)

    assert email.attachments == ()
    assert "calendar.google.com" not in email.html and "Google Calendar" not in email.text


def test_only_scheduled_offers_a_calendar() -> None:
    assert [kind for kind, copy in COPY.items() if copy.offers_calendar] == [NotificationKind.SCHEDULED]
    assert _compose(NotificationKind.SCHEDULED).attachments[0].filename == "exam.ics"


def test_start_comes_from_each_kind() -> None:
    assert COPY[NotificationKind.SCHEDULED].start_of(FACTS, NOW) == START
    assert COPY[NotificationKind.STARTED].start_of(FACTS, NOW) == NOW
    assert COPY[NotificationKind.DETAILS].start_of(FACTS, NOW) is None
