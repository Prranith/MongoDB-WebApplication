"""QStash wake-up calls: booking, relay hops, stale messages, signature check."""

import base64
import hashlib
import hmac
import json
import time
import uuid
from unittest.mock import MagicMock, patch

from api.index import app
from services.exam import exam_timer
from services.exam.room_service import RoomService
from services.shared import redis_client

client = app.test_client()
app.testing = True

ENV = {"QSTASH_TOKEN": "tok", "QSTASH_URL": "https://qstash.example", "QSTASH_CURRENT_SIGNING_KEY": "sig_current",
       "QSTASH_NEXT_SIGNING_KEY": "sig_next", "PUBLIC_APP_URL": "https://app.example"}


def _room(duration=60):
    mentor = f"m-{uuid.uuid4().hex[:6]}"
    room_id = RoomService.create_room("Finals", mentor, True, duration, False, False, 5, 3)["roomId"]
    return room_id, mentor


def _schedule(room_id, start):
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "scheduledStartAt", str(start), "scheduleReady", "1"]])


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _token(body: bytes, key="sig_current", now=None, **claims):
    now = int(now or time.time())
    payload = {"iss": "Upstash", "sub": "https://app.example/api/exam/timer", "iat": now, "nbf": now, "exp": now + 300,
               "body": _b64(hashlib.sha256(body).digest()), **claims}
    head = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    part = _b64(json.dumps(payload).encode())
    sig = hmac.new(key.encode(), f"{head}.{part}".encode(), hashlib.sha256).digest()
    return f"{head}.{part}.{_b64(sig)}"


def _qstash_ok():
    resp = MagicMock(status_code=201)
    resp.json.return_value = {"messageId": "msg_1"}
    return resp


def test_schedule_within_a_week_books_one_call_at_the_deadline():
    room_id, _ = _room(duration=60)
    now = 1_900_000_000
    _schedule(room_id, now + 3600)
    with patch.dict("os.environ", ENV), patch("services.exam.exam_timer.requests.post", return_value=_qstash_ok()) as post:
        result = exam_timer.arm(room_id, now=now)
        again = exam_timer.arm(room_id, now=now + 10)
    deadline = now + 3600 + 3600 + 120
    assert result["armed"] and result["deadline"] == deadline and result["hopAt"] == deadline
    assert again["reason"] == "already_booked" and post.call_count == 1   # no duplicate booking
    url = post.call_args.args[0]
    assert url == "https://qstash.example/v2/publish/https://app.example/api/exam/timer"
    assert post.call_args.kwargs["headers"]["Upstash-Delay"] == f"{deadline - now}s"
    assert json.loads(post.call_args.kwargs["data"]) == {"roomId": room_id, "deadline": deadline}


def test_exam_three_weeks_away_is_relayed_in_hops_then_ended():
    room_id, _ = _room(duration=30)
    now = 1_900_000_000
    start = now + 21 * 24 * 3600
    _schedule(room_id, start)
    deadline = start + 30 * 60 + 120
    with patch.dict("os.environ", ENV), patch("services.exam.exam_timer.requests.post", return_value=_qstash_ok()) as post, \
            patch("services.notifications.exam_results.send_results_email") as mail:
        first = exam_timer.arm(room_id, now=now)
        assert first["hopAt"] == now + exam_timer.MAX_HOP_SECONDS
        t = now
        hops = 0
        while True:
            t = int(redis_client.hgetall(f"room:{room_id}")["timerHopAt"])
            outcome = exam_timer.handle({"roomId": room_id, "deadline": deadline}, now=t)
            hops += 1
            if outcome["action"] != "relayed":
                break
        assert outcome["action"] == "ended" and t == deadline
        assert hops == 4 and post.call_count == 4                     # 3 relays of 6 days + the final call
        for call in post.call_args_list:
            assert int(call.kwargs["headers"]["Upstash-Delay"][:-1]) <= exam_timer.MAX_HOP_SECONDS
        mail.assert_called_once()
    meta = redis_client.hgetall(f"room:{room_id}")
    assert meta["status"] == "ended" and int(meta["startedAt"]) == start and int(meta["endedAt"]) == start + 1800


def test_stale_and_finished_calls_do_nothing():
    room_id, mentor = _room(duration=60)
    now = 1_900_000_000
    _schedule(room_id, now + 600)
    old_deadline = now + 600 + 3600 + 120
    RoomService.set_settings(room_id, mentor, {"duration": 90})            # time limit changed after booking
    assert exam_timer.handle({"roomId": room_id, "deadline": old_deadline}, now=old_deadline)["reason"] == "stale"
    RoomService.end_room(room_id, mentor)
    new_deadline = now + 600 + 5400 + 120
    assert exam_timer.handle({"roomId": room_id, "deadline": new_deadline}, now=new_deadline)["reason"] == "already_ended"
    assert exam_timer.handle({"roomId": "00000000000", "deadline": 5}, now=10)["reason"] == "room_gone"


def test_untimed_or_unconfigured_rooms_are_not_booked():
    mentor = f"m-{uuid.uuid4().hex[:6]}"
    untimed = RoomService.create_room("Open", mentor, False, 60, False, False, 5, 3)["roomId"]
    with patch.dict("os.environ", ENV), patch("services.exam.exam_timer.requests.post") as post:
        assert exam_timer.arm(untimed)["reason"] == "nothing_to_book"
        post.assert_not_called()
    room_id, _ = _room()
    with patch.dict("os.environ", {"QSTASH_TOKEN": ""}):
        assert exam_timer.arm(room_id)["reason"] == "not_configured"


def test_signature_accepts_current_or_next_key_and_rejects_forgeries():
    body = b'{"roomId":"1","deadline":2}'
    with patch.dict("os.environ", ENV):
        assert exam_timer.verify_signature(_token(body), body)
        assert exam_timer.verify_signature(_token(body, key="sig_next"), body)
        assert not exam_timer.verify_signature(_token(body, key="sig_wrong"), body)
        assert not exam_timer.verify_signature(_token(body), b'{"roomId":"2","deadline":2}')   # body swapped
        assert not exam_timer.verify_signature(_token(body, now=time.time() - 3600), body)    # expired
        assert not exam_timer.verify_signature(_token(body, iss="Someone"), body)
        assert not exam_timer.verify_signature("not.a.jwt", body)


def test_timer_route_requires_signature_even_without_sign_in():
    room_id, _ = _room(duration=1)
    started = int(time.time()) - 600
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "status", "live", "startedAt", str(started)]])
    deadline = started + 60 + 120
    body = json.dumps({"roomId": room_id, "deadline": deadline}).encode()
    with patch.dict("os.environ", {**ENV, "EXAM_AUTH_REQUIRED": "1"}), \
            patch("services.notifications.exam_results.send_results_email"):
        forged = client.post("/api/exam/timer", data=body, headers={"Upstash-Signature": _token(body, key="bad")})
        assert forged.status_code == 401
        assert redis_client.hgetall(f"room:{room_id}")["status"] == "live"
        ok = client.post("/api/exam/timer", data=body, headers={"Upstash-Signature": _token(body)})
        assert ok.status_code == 200 and ok.get_json()["action"] == "ended"
        other = client.get(f"/api/exam/room/{room_id}")                   # every other exam API still needs sign-in
        assert other.status_code == 401
    assert redis_client.hgetall(f"room:{room_id}")["status"] == "ended"


def test_mentor_start_books_the_end_call():
    room_id, mentor = _room(duration=45)
    with patch.dict("os.environ", ENV), patch("services.exam.exam_timer.requests.post", return_value=_qstash_ok()) as post:
        res = client.post(f"/api/exam/room/{room_id}/start", json={"mentorId": mentor})
    assert res.status_code == 200
    assert post.call_count == 1
    assert json.loads(post.call_args.kwargs["data"])["deadline"] == res.get_json()["startedAt"] + 45 * 60 + 120
