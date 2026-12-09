"""Exam details email to the mentor (scheduled and manual start)."""

import json
import time
import uuid
from email import message_from_bytes
from email.message import EmailMessage
from unittest.mock import patch

import pytest

from api.index import app
from services.auth import auth_service
from services.exam.room_service import RoomService
from services.notifications import exam_mail
from services.shared import redis_client, room_ids

MENTOR = {"id": "acct-1", "email": "mentor@example.edu", "name": "Asha Rao"}
QUESTIONS = [
    {"id": "q1", "type": "mcq", "title": "A", "marks": 5, "options": ["x", "y"], "correctOption": 0},
    {"id": "q2", "type": "coding", "title": "B", "marks": 20, "allowedLanguages": ["python", "java"]},
]


def _room(scheduled=0, fullscreen=True, block=True):
    mentor = f"mentor-{uuid.uuid4().hex[:6]}"
    room_id = RoomService.create_room("Data Structures Mid-Term", mentor, True, 90, fullscreen, block, 3, 4, scheduled_start_at=scheduled)["roomId"]
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "questions", json.dumps(QUESTIONS)]])
    return room_id, mentor


def test_scheduled_email_has_link_time_rules_share_text_and_calendar():
    start = int(time.time()) + 2 * 86400
    room_id, _ = _room(scheduled=start)
    try:
        facts = exam_mail.exam_facts(room_id, redis_client.hgetall(f"room:{room_id}"))
        mail = exam_mail.build_email("scheduled", facts, base_url="https://codeleaf.example", mentor_name="Asha Rao", tz_offset=330, tz_label="IST")
        invite = f"https://codeleaf.example/j/{room_id}"
        assert mail["subject"].startswith("Scheduled: “Data Structures Mid-Term” starts")
        assert "IST (UTC+05:30)" in mail["subject"]
        for text in (mail["html"], mail["text"]):
            assert invite in text and room_ids.display(room_id) in text
            assert "2 questions" in text and "25 marks" in text
            assert "Fullscreen" in text and "after 3 exits" in text and "after 4 attempts" in text
        assert "cid:codeleaf-logo" in mail["html"] and "https://wa.me/?text=" in mail["html"]
        assert "calendar.google.com" in mail["html"] and "BEGIN:VEVENT" in mail["ics"]
        assert invite in mail["shareText"] and "Duration: 90 minutes" in mail["shareText"]
    finally:
        redis_client.delete_room(room_id)


def test_guidelines_leave_out_proctoring_that_is_off():
    room_id, _ = _room(fullscreen=False, block=False)
    try:
        facts = exam_mail.exam_facts(room_id, redis_client.hgetall(f"room:{room_id}"))
        mail = exam_mail.build_email("started", facts, base_url="https://x.example")
        assert "Fullscreen is required" not in mail["text"] and "Copy and paste are blocked" not in mail["text"]
        assert "Live now:" in mail["subject"] and mail["ics"] == ""
    finally:
        redis_client.delete_room(room_id)


def test_message_has_html_inline_logo_and_calendar_attachment():
    message = auth_service._compose_message(
        "Subject", "sender@example.edu", "mentor@example.edu", "plain", "<img src='cid:codeleaf-logo'>",
        exam_mail.inline_images(), [("exam.ics", "text", "calendar", b"BEGIN:VCALENDAR")],
    )
    parsed = message_from_bytes(message.as_bytes())
    types = [part.get_content_type() for part in parsed.walk()]
    assert "text/plain" in types and "text/html" in types and "image/png" in types and "text/calendar" in types
    assert any(part.get("Content-ID") == "<codeleaf-logo>" for part in parsed.walk())


def test_each_event_is_mailed_once_and_a_new_time_is_a_new_event():
    start = int(time.time()) + 3600
    room_id, _ = _room(scheduled=start)
    sent = []
    try:
        with patch.object(auth_service, "_send_email_message", side_effect=lambda *a, **k: sent.append(a[0]) or True):
            first = exam_mail.send_exam_email(room_id, "scheduled", user=MENTOR, base_url="https://x.example")
            again = exam_mail.send_exam_email(room_id, "scheduled", user=MENTOR, base_url="https://x.example")
            redis_client.redis_cmd([["HSET", f"room:{room_id}", "scheduledStartAt", str(start + 600)]])
            moved = exam_mail.send_exam_email(room_id, "scheduled", user=MENTOR, base_url="https://x.example")
        assert first == {"sent": True, "to": "me•••@example.edu"}
        assert again["reason"] == "already_sent" and moved["sent"]
        assert len(sent) == 2
    finally:
        redis_client.delete_room(room_id)


def test_mail_failure_never_breaks_the_exam_action():
    room_id, _ = _room()
    try:
        with patch.object(auth_service, "_send_email_message", side_effect=RuntimeError("smtp down")):
            result = exam_mail.send_exam_email(room_id, "started", user=MENTOR, base_url="https://x.example")
        assert result["sent"] is False and result["reason"] == "error" and "smtp down" in result["error"]
    finally:
        redis_client.delete_room(room_id)


def test_start_and_schedule_routes_email_the_signed_in_mentor():
    app.testing = True
    client = app.test_client()
    mentor = "acct-mail"
    user = {"id": mentor, "email": "mentor@example.edu", "name": "Asha"}
    start = int(time.time()) + 7200
    room_id = RoomService.create_room("Routes", mentor, False, 30, False, False, 5, scheduled_start_at=start)["roomId"]
    subjects = []
    try:
        with patch("services.auth.auth_service.current_user", return_value=user), \
             patch.object(auth_service, "_send_email_message", side_effect=lambda *a, **k: subjects.append(a[0]) or True):
            res = client.post(f"/api/exam/room/{room_id}/schedule", json={"scheduledStartAt": start, "ready": True, "tzOffsetMinutes": 330, "tzLabel": "IST"})
            assert res.status_code == 200 and res.get_json()["mail"]["sent"]
            # A plain Start cannot skip the schedule; "Start now" (override) can.
            res = client.post(f"/api/exam/room/{room_id}/start", json={})
            assert res.status_code == 409 and res.get_json()["code"] == "SCHEDULED"
            res = client.post(f"/api/exam/room/{room_id}/start", json={"overrideSchedule": True})
            assert res.status_code == 200 and res.get_json()["mail"]["sent"]
            res = client.post(f"/api/exam/room/{room_id}/email-details", json={})
            assert res.status_code == 200
        assert subjects[0].startswith("Scheduled:") and subjects[1].startswith("Live now:") and subjects[2].startswith("Live now:")
    finally:
        redis_client.delete_room(room_id)
