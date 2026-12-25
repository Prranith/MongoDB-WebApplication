from __future__ import annotations

import csv
import io
from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import pytest

from codeleaf.common.ids import hmac_hex
from codeleaf.contracts.events import ExamEnded, ExamScheduled, ExamStarted
from codeleaf.contracts.notification import DeliveryFailed, Mailer
from codeleaf.services.notification.tests.support import MENTOR, ROOM, START, make_harness, outbox

BASE = "https://codeleaf.example"


def _scheduled(at=START, offset=330, label="IST"):
    return ExamScheduled(room_id=ROOM, mentor_id=MENTOR, scheduled_start_at=at, tz_offset_minutes=offset,
                         tz_label=label)


def _ended():
    return ExamEnded(room_id=ROOM, mentor_id=MENTOR, ended_at=START + timedelta(minutes=90), reason="manual")


def _break_transport(h, monkeypatch) -> None:
    def fail(message):
        raise DeliveryFailed("smtp down")

    monkeypatch.setattr(h.container.resolve(Mailer).transport, "send", fail)


def test_scheduled_email_goes_to_mentor_with_local_time_and_ics() -> None:
    h, _ = make_harness(settings={"public_base_url": BASE})

    h.events.publish(_scheduled())

    [message] = outbox(h)
    assert message.to == ("ada@example.com",)
    assert message.subject.startswith("Scheduled: “Data Structures Midterm” starts")
    assert "9:30 AM IST (UTC+05:30)" in message.subject
    assert f"{BASE}/j/{ROOM}" in message.text
    assert "123 4567 8901" in message.text
    assert "Fullscreen is required" in message.text
    assert "3 questions (2 multiple choice, 1 coding) · 40 marks" in message.text
    assert "Languages: C, Python" in message.text
    [ics] = message.attachments
    assert ics.filename == "exam.ics" and ics.mime_type == "text/calendar"
    assert b"DTSTART:20260302T040000Z" in ics.content and b"DTEND:20260302T053000Z" in ics.content
    assert {image.content_id for image in message.inline_images} == {"codeleaf-logo", "codeleaf-wordmark"}
    assert "cid:codeleaf-logo" in message.html


def test_each_event_is_mailed_once_but_a_new_schedule_is_a_new_event() -> None:
    h, _ = make_harness()

    h.events.publish(_scheduled())
    h.events.publish(_scheduled())
    assert len(outbox(h)) == 1

    h.events.publish(_scheduled(at=START + timedelta(hours=1)))
    assert len(outbox(h)) == 2

    h.events.publish(ExamStarted(room_id=ROOM, mentor_id=MENTOR, started_at=START))
    h.events.publish(ExamStarted(room_id=ROOM, mentor_id=MENTOR, started_at=START))
    assert len(outbox(h)) == 3
    assert outbox(h)[-1].subject.startswith("Live now:")


def test_links_are_omitted_without_a_public_url() -> None:
    h, _ = make_harness()
    h.events.publish(_scheduled())
    message = outbox(h)[0]
    assert "/j/" not in message.text
    assert "Enter the Room ID on the CodeLeaf Exam portal." in message.text
    assert "codeleaf-org.vercel.app" not in message.html


def test_results_email_has_safe_csv_sheets_and_signed_archive_link() -> None:
    h, _ = make_harness(settings={"public_base_url": BASE})

    h.events.publish(_ended())

    [message] = outbox(h)
    assert message.subject == "Results: “Data Structures Midterm” — 3 students"
    assert "Clean: 1   Flagged: 2   Blocked: 1" in message.text
    sheets = {a.filename: a for a in message.attachments}
    assert set(sheets) == {"results_all.csv", "results_clean.csv"}
    raw = sheets["results_all.csv"].content
    assert raw.startswith("\ufeff".encode())
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
    header = rows[0]
    assert header[:3] == ["Rank", "Name", "Roll No"]
    assert header[10:] == ["Fullscreen Exits", "Copy/Paste Attempts", "Total Flags", "Blocked", "Block Reason"]
    turing, evil = rows[2], rows[3]
    assert turing[10:14] == ["1", "1", "2", "No"]
    assert evil[1] == "'=HYPERLINK(\"http://evil\")" and evil[2] == "'+R2"
    assert evil[10:] == ["3", "0", "3", "Yes", "Left fullscreen too often"]
    clean = list(csv.reader(io.StringIO(sheets["results_clean.csv"].content.decode("utf-8-sig"))))
    assert [r[1] for r in clean[1:]] == ["Grace Hopper"]

    url = next(line for line in message.text.splitlines() if "/archive/download" in line)
    parsed = urlparse(url)
    assert parsed.path == f"/api/v1/exams/{ROOM}/archive/download"
    query = {k: v[0] for k, v in parse_qs(parsed.query).items()}
    assert int(query["exp"]) == int(h.clock.timestamp()) + 24 * 3600
    assert query["sig"] == hmac_hex("test-secret", f"exam-archive:{ROOM}:{query['exp']}")


def test_results_without_public_url_have_no_archive_link() -> None:
    h, _ = make_harness()
    h.events.publish(_ended())
    assert "archive" not in outbox(h)[0].text.lower().split("attached")[-1]


def test_failed_send_is_recorded_released_and_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    h, _ = make_harness()
    mentor = h.login_as(MENTOR)
    transport = h.container.resolve(Mailer).transport
    original = transport.send
    _break_transport(h, monkeypatch)

    h.events.publish(_ended())  # must not raise to the publisher

    status = mentor.get(f"/api/v1/notifications/exams/{ROOM}").json()
    assert status["results"]["state"] == "failed" and status["results"]["error"] == "smtp down"

    monkeypatch.setattr(transport, "send", original)
    h.events.publish(_ended())
    status = mentor.get(f"/api/v1/notifications/exams/{ROOM}").json()
    assert status["results"]["state"] == "sent" and status["results"]["sentAt"].endswith("Z")
    assert len(outbox(h)) == 1


def test_unknown_mentor_is_recorded_as_failure_not_raised() -> None:
    h, exams = make_harness()
    exams.summaries[ROOM] = exams.summaries[ROOM].__class__(**{**exams.summaries[ROOM].__dict__,
                                                               "mentor_id": "ghost"})
    h.events.publish(ExamStarted(room_id=ROOM, mentor_id="ghost", started_at=START))
    assert outbox(h) == []
