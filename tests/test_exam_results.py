"""Results email at the end of an exam: sheets, clean list, signed archive link, auto-end."""

import json
import time
import uuid
from unittest.mock import patch

from api.index import app
from services.exam.room_service import RoomService
from services.notifications import exam_results
from services.shared import redis_client

client = app.test_client()
app.testing = True


def _room(timed=True, duration=30):
    mentor = f"m-{uuid.uuid4().hex[:6]}"
    room_id = RoomService.create_room("Finals", mentor, timed, duration, True, True, 5, 3)["roomId"]
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "mentorEmail", "mentor@example.com", "mentorName", "Asha Rao",
                             "mailBaseUrl", "https://example.test"]])
    RoomService.save_questions(room_id, mentor, [{"id": "q1", "type": "mcq", "text": "t", "marks": 5, "options": ["a", "b"], "correctOption": 0}])
    return room_id, mentor


ROWS = [
    {"rank": 1, "name": "=cmd()", "rollNo": "1", "branch": "IT", "totalScore": 5, "answered": 1, "correct": 1,
     "fullscreenExits": 0, "copyPasteAttempts": 0, "isBlocked": False},
    {"rank": 2, "name": "Flagged", "rollNo": "2", "branch": "IT", "totalScore": 4, "fullscreenExits": 2, "copyPasteAttempts": 1, "isBlocked": False},
    {"rank": 3, "name": "Blocked", "rollNo": "3", "branch": "IT", "totalScore": 0, "isBlocked": True, "blockReason": "Too many exits"},
]


def test_sheets_split_clean_students_and_guard_against_formula_injection():
    facts = {"title": "Finals", "displayId": "123 4567 8901", "questionCount": 1, "startedAt": 1_700_000_000}
    mail = exam_results.build_results_email(facts, ROWS, 5, base_url="https://x", archive_link="https://x/a",
                                            archive_expires=1_700_090_000, ended_at=1_700_003_600)
    every = mail["allCsv"].decode("utf-8-sig").splitlines()
    clean = mail["cleanCsv"].decode("utf-8-sig").splitlines()
    assert len(every) == 4 and len(clean) == 2 and mail["cleanCount"] == 1
    assert "'=cmd()" in every[1]                                   # a formula is never executed by Excel
    assert "Fullscreen Exits" in every[0] and "Copy/Paste Attempts" in every[0] and "Blocked" in every[0]
    assert ",2,1,3,No," in every[2] and ",Yes,Too many exits," in every[3]
    assert "expires" in mail["html"] and "results_clean.csv" in mail["html"]


def test_archive_link_is_signed_per_room_and_expires():
    url, expires = exam_results.archive_url("https://x", "12345678901", now=1000)
    sig = url.split("sig=")[1]
    assert expires == 1000 + 24 * 3600
    with patch("time.time", return_value=2000):
        assert exam_results.verify_archive("12345678901", expires, sig)
        assert not exam_results.verify_archive("12345678902", expires, sig)          # another room
        assert not exam_results.verify_archive("12345678901", expires + 1, sig)      # tampered expiry
    with patch("time.time", return_value=expires + 1):
        assert not exam_results.verify_archive("12345678901", expires, sig)          # expired


def test_archive_download_needs_a_valid_signature_and_returns_a_file():
    room_id, _ = _room()
    try:
        assert client.get(f"/api/exam/room/{room_id}/archive/download?exp=9999999999&sig=bad").status_code == 403
        url, _ = exam_results.archive_url("", room_id)
        res = client.get(url)
        assert res.status_code == 200 and "attachment" in res.headers["Content-Disposition"]
        assert json.loads(res.data)["roomId"]
    finally:
        redis_client.delete_room(room_id)


def test_a_timed_exam_ends_itself_after_the_deadline_and_mails_results_once():
    room_id, mentor = _room(duration=30)
    try:
        RoomService.start_room(room_id, mentor)
        past = int(time.time()) - 31 * 60 - RoomService.AUTO_END_GRACE_SECONDS
        redis_client.redis_cmd([["HSET", f"room:{room_id}", "startedAt", str(past)]])
        with patch("services.auth.auth_service._send_email_message") as send:
            assert RoomService.get_room_status(room_id)["roomStatus"] == "ended"
            RoomService.get_room_status(room_id)
            RoomService.end_room(room_id, mentor)
            exam_results.send_results_email(room_id)                  # a manual end afterwards: still once
        assert send.call_count == 1
        subject, recipient = send.call_args[0][0], send.call_args[0][1]
        names = [a[0] for a in send.call_args[1]["attachments"]]
        assert recipient == "mentor@example.com" and "Finals" in subject and names == ["results_all.csv", "results_clean.csv"]
    finally:
        redis_client.delete_room(room_id)


def test_an_exam_still_inside_its_time_is_not_ended():
    room_id, mentor = _room(duration=30)
    try:
        RoomService.start_room(room_id, mentor)
        assert RoomService.get_room_status(room_id)["roomStatus"] == "live"
    finally:
        redis_client.delete_room(room_id)


def test_a_failed_send_can_be_retried_by_a_later_trigger():
    room_id, mentor = _room()
    try:
        RoomService.end_room(room_id, mentor)
        with patch("services.auth.auth_service._send_email_message", side_effect=RuntimeError("smtp down")):
            assert exam_results.send_results_email(room_id)["reason"] == "error"
        with patch("services.auth.auth_service._send_email_message") as send:
            assert exam_results.send_results_email(room_id)["sent"] is True
        assert send.call_count == 1
    finally:
        redis_client.delete_room(room_id)
