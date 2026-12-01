"""Zoom-style room IDs, ID reservations, scheduled exams and invite links."""

import json
import time
import uuid
from unittest.mock import MagicMock, patch

import pymongo
import pytest

from api.index import app
from services.exam import room_service as exam_module
from services.exam.room_service import RoomService
from services.meeting.meeting_service import MeetingService
from services.shared import redis_client, retention, room_ids


@pytest.fixture
def db():
    return redis_client.get_exam_db()


@pytest.fixture
def client():
    app.testing = True
    return app.test_client()


def _mentor():
    return f"mentor-{uuid.uuid4().hex[:6]}"


# ── Format ──────────────────────────────────────────────────────────────────

def test_ids_are_eleven_digits_and_accept_spaced_input():
    room_id = room_ids.random_id()
    assert room_ids.PATTERN.match(room_id)
    assert room_ids.normalize("123 4567 8901") == "12345678901"
    assert room_ids.normalize(" 123-4567-8901 ") == "12345678901"
    assert room_ids.display("12345678901") == "123 4567 8901"
    assert room_ids.is_valid("123 4567 8901")
    assert room_ids.is_valid("mng-4x9")  # rooms created before the switch
    assert not room_ids.is_valid("1234")
    assert not room_ids.is_valid("<script>")


# ── Reservations ────────────────────────────────────────────────────────────

def test_reservation_skips_ids_used_by_exams_meetings_or_other_forms(db):
    db["rooms"].insert_one({"_id": "11111111111"})
    db["meeting_rooms"].insert_one({"_id": "22222222222"})
    db[room_ids.RESERVATIONS].insert_one({"_id": "33333333333", "token": "other"})
    attempts = []
    with patch.object(room_ids, "random_id", side_effect=["11111111111", "22222222222", "33333333333", "44444444444"]):
        room_id, token = room_ids.reserve("exam", on_attempt=lambda n, c, ok: attempts.append((c, ok)), db=db)
    assert room_id == "44444444444" and token
    assert attempts == [("11111111111", False), ("22222222222", False), ("33333333333", False), ("44444444444", True)]
    held = db[room_ids.RESERVATIONS].find_one({"_id": room_id})
    assert held["token"] == token and held["expireAt"]


def test_reservation_gives_up_instead_of_looping_forever(db):
    db["rooms"].insert_one({"_id": "55555555555"})
    with patch.object(room_ids, "ATTEMPTS", 3), patch.object(room_ids, "random_id", return_value="55555555555"):
        with pytest.raises(RuntimeError):
            room_ids.reserve("exam", db=db)


def test_exam_uses_the_reserved_id_only_with_its_token(db):
    reserved, token = room_ids.reserve("exam", db=db)
    stranger = RoomService.create_room("Stolen", _mentor(), False, 30, False, False, 5, requested_room_id=reserved, reservation_token="wrong")
    assert stranger["roomId"] != reserved
    mine = RoomService.create_room("Mine", _mentor(), False, 30, False, False, 5, requested_room_id=room_ids.display(reserved), reservation_token=token)
    assert mine["roomId"] == reserved
    assert db[room_ids.RESERVATIONS].count_documents({"_id": reserved}) == 0
    for room in (stranger, mine):
        redis_client.delete_room(room["roomId"])


def test_exam_creation_retries_atomic_id_collision():
    with patch.object(room_ids, "random_id", side_effect=["66666666661", "66666666662"]):
        with patch.object(exam_module, "create_room_document", side_effect=[False, True]) as insert:
            room = RoomService.create_room("Review", "mentor-1", True, 30, False, False, 5)
    assert room["roomId"] == "66666666662"
    assert [call.args[0] for call in insert.call_args_list] == ["66666666661", "66666666662"]


def test_meeting_creation_retries_generated_id_collision():
    collection = MagicMock()
    collection.insert_one.side_effect = [pymongo.errors.DuplicateKeyError("duplicate"), MagicMock()]
    with patch.object(MeetingService, "_collection", return_value=collection):
        with patch.object(room_ids, "random_id", side_effect=["77777777771", "77777777772"]):
            room = MeetingService.create_room(host_name="Host")
    assert room["roomId"] == "77777777772"
    assert collection.insert_one.call_count == 2
    MeetingService._rooms.pop(room["roomId"], None)


def test_new_room_id_endpoint_streams_progress_then_the_reserved_id(client):
    res = client.post("/api/exam/new-room-id", json={}, headers={"Accept": "application/x-ndjson"})
    lines = [json.loads(line) for line in res.get_data(as_text=True).splitlines() if line.strip()]
    labels = [line.get("label") for line in lines if line.get("type") == "progress"]
    assert "Creating room…" in labels and "Room ID reserved" in labels
    result = next(line for line in lines if line.get("type") == "result")["data"]
    assert result["status"] == "ok" and room_ids.PATTERN.match(result["roomId"]) and result["token"]
    assert result["display"] == room_ids.display(result["roomId"])


# ── Scheduled exams ─────────────────────────────────────────────────────────

def test_schedule_must_be_in_the_future_and_within_90_days():
    now = int(time.time())
    with pytest.raises(ValueError):
        RoomService.validate_schedule(now + 10, now)
    with pytest.raises(ValueError):
        RoomService.validate_schedule(now + 91 * 86400, now)
    assert RoomService.validate_schedule((now + 3600) * 1000, now) == now + 3600  # milliseconds accepted
    assert RoomService.validate_schedule(None, now) == 0


def test_scheduled_exam_starts_by_itself_only_when_prepared_and_due():
    mentor = _mentor()
    start = int(time.time()) + 2 * 86400
    room = RoomService.create_room("Scheduled", mentor, True, 45, False, False, 5, scheduled_start_at=start)
    room_id = room["roomId"]
    try:
        assert room["scheduledStartAt"] == start
        # Due but not prepared: stays waiting.
        with patch("time.time", return_value=start + 5):
            assert RoomService.get_room_status(room_id)["roomStatus"] == "waiting"
        RoomService.set_schedule(room_id, mentor, start, ready=True)
        status = RoomService.get_room_status(room_id)
        assert status["roomStatus"] == "waiting" and status["scheduledStartAt"] == start and status["scheduleReady"]
        with patch("time.time", return_value=start + 5):
            status = RoomService.get_room_status(room_id)
            assert status["roomStatus"] == "live"
            assert status["startedAt"] == start  # the timer counts from the scheduled time
            view = RoomService.get_room(room_id, mentor)
            assert view["meta"]["status"] == "live"
        # Exactly once: a second due poll changes nothing.
        assert redis_client.start_room_if_due(room_id, start + 10) is None
    finally:
        redis_client.delete_room(room_id)


def test_editing_questions_requires_preparing_the_schedule_again():
    mentor = _mentor()
    start = int(time.time()) + 3600
    room_id = RoomService.create_room("Edit", mentor, False, 30, False, False, 5, scheduled_start_at=start)["roomId"]
    try:
        RoomService.set_schedule(room_id, mentor, start, ready=True)
        RoomService.save_questions(room_id, mentor, [{"id": "q1", "type": "mcq", "title": "New", "options": ["a", "b"], "correctOption": 0}])
        assert RoomService.get_room_status(room_id)["scheduleReady"] is False
    finally:
        redis_client.delete_room(room_id)


def test_scheduled_room_is_kept_until_a_day_after_the_exam(db):
    mentor = _mentor()
    start = int(time.time()) + 5 * 86400
    room_id = RoomService.create_room("Later", mentor, True, 60, False, False, 5, scheduled_start_at=start)["roomId"]
    try:
        expiry = db["rooms"].find_one({"_id": room_id})["expireAt"]
        expiry = expiry.timestamp() if expiry.tzinfo else expiry.replace(tzinfo=__import__("datetime").timezone.utc).timestamp()
        assert expiry >= start + 3600 + retention.RETENTION_SECONDS - 5
    finally:
        redis_client.delete_room(room_id)


def test_only_the_mentor_can_schedule_and_only_before_the_start():
    mentor = _mentor()
    room_id = RoomService.create_room("Perm", mentor, False, 30, False, False, 5)["roomId"]
    try:
        with pytest.raises(PermissionError):
            RoomService.set_schedule(room_id, "someone-else", int(time.time()) + 3600)
        RoomService.start_room(room_id, mentor)
        with pytest.raises(ValueError):
            RoomService.set_schedule(room_id, mentor, int(time.time()) + 3600)
    finally:
        redis_client.delete_room(room_id)


# ── Invite links ────────────────────────────────────────────────────────────

def test_invite_link_identifies_exam_rooms_and_rejects_junk(client):
    room_id = RoomService.create_room("Invite", _mentor(), False, 30, False, False, 5)["roomId"]
    try:
        page = client.get(f"/j/{room_ids.display(room_id).replace(' ', '%20')}").get_data(as_text=True)
        invite = json.loads(page.split("window.__CODELEAF_INVITE = ", 1)[1].split(";</script>", 1)[0])
        assert invite == {"roomId": room_id, "kind": "exam", "display": room_ids.display(room_id)}
        missing = client.get("/j/99999999999").get_data(as_text=True)
        assert '"kind":""' in missing
        junk = client.get("/j/%3Cscript%3E").get_data(as_text=True)
        assert "<script>window.__CODELEAF_INVITE = {\"roomId\":\"\"" in junk
    finally:
        redis_client.delete_room(room_id)


def test_exam_urls_accept_spaced_room_ids(client):
    room_id = RoomService.create_room("Spaced", _mentor(), False, 30, False, False, 5)["roomId"]
    try:
        res = client.get(f"/api/exam/room/{room_ids.display(room_id).replace(' ', '%20')}/status")
        assert res.status_code == 200 and res.get_json()["roomStatus"] == "waiting"
    finally:
        redis_client.delete_room(room_id)
