"""QStash timer booking (with hops), the signed webhook, and signature verification."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from typing import Any

import httpx
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.contracts.events import ExamEnded
from codeleaf.services.exam import module as exam_module
from codeleaf.services.exam.domain.exam import MAX_HOP_SECONDS
from codeleaf.services.exam.infrastructure.qstash import QStashTimerScheduler, UpstashSignatureVerifier
from codeleaf.services.exam.tests.conftest import MCQ, ExamWorld

CURRENT_KEY, NEXT_KEY = "sig-current", "sig-next"
ENV = {"QSTASH_TOKEN": "qstash-token", "QSTASH_CURRENT_SIGNING_KEY": CURRENT_KEY,
       "QSTASH_NEXT_SIGNING_KEY": NEXT_KEY}
WEBHOOK = "/api/v1/webhooks/exam-timer"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def sign(body: bytes, key: str = CURRENT_KEY, *, now: float, **claims: Any) -> str:
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = _b64(json.dumps({"iss": "Upstash", "sub": "https://app.example" + WEBHOOK, "exp": now + 300,
                               "nbf": now, "iat": now, "body": _b64(hashlib.sha256(body).digest()),
                               **claims}).encode())
    signature = _b64(hmac.new(key.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest())
    return f"{header}.{payload}.{signature}"


class QStashRecorder:
    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.fail = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail:
            return httpx.Response(500, json={"error": "down"})
        return httpx.Response(201, json={"messageId": f"msg-{len(self.requests)}"})

    def bodies(self) -> list[dict]:
        return [json.loads(r.content) for r in self.requests]


@pytest.fixture
def qstash(monkeypatch: pytest.MonkeyPatch) -> QStashRecorder:
    recorder = QStashRecorder()

    def scheduler(**kwargs: Any) -> QStashTimerScheduler:
        return QStashTimerScheduler(**kwargs, client=httpx.Client(transport=httpx.MockTransport(recorder.handler)))

    monkeypatch.setattr(exam_module, "QStashTimerScheduler", scheduler)
    return recorder


@pytest.fixture
def timed_world(qstash: QStashRecorder) -> ExamWorld:
    return ExamWorld(env=ENV, settings={"public_base_url": "https://app.example"})


def _call(world: ExamWorld, body: dict, *, key: str = CURRENT_KEY, **claims: Any) -> httpx.Response:
    raw = json.dumps(body).encode()
    token = sign(raw, key, now=world.clock.timestamp(), **claims)
    return world.harness.anonymous().post(WEBHOOK, content=raw, headers={
        "Upstash-Signature": token, "Content-Type": "application/json"})


def test_start_books_one_wakeup_at_the_deadline(timed_world: ExamWorld, qstash: QStashRecorder) -> None:
    timed_world.create(settings={"timed": True, "durationMinutes": 30})
    assert qstash.requests == []                       # nothing to book while waiting without a schedule
    started = timed_world.start()
    timed_world.start()
    assert len(qstash.requests) == 1
    request = qstash.requests[0]
    assert str(request.url) == "https://qstash.upstash.io/v2/publish/https://app.example" + WEBHOOK
    assert request.headers["authorization"] == "Bearer qstash-token"
    assert request.headers["upstash-delay"] == f"{30 * 60 + 120}s"
    assert qstash.bodies()[0]["roomId"] == timed_world.room
    assert started["status"] == "live"


def test_changing_the_time_limit_rebooks_and_stale_calls_are_ignored(timed_world: ExamWorld,
                                                                    qstash: QStashRecorder) -> None:
    timed_world.create(settings={"timed": True, "durationMinutes": 30})
    start_at = int(timed_world.clock.timestamp()) + 600
    timed_world.mentor.put(timed_world.url("/schedule"), json={"startAt": start_at, "confirmed": True})
    timed_world.mentor.patch(timed_world.url("/settings"), json={"durationMinutes": 45})
    assert len(qstash.requests) == 2
    old, new = qstash.bodies()
    assert new["deadline"] - old["deadline"] == 15 * 60
    timed_world.clock.advance(old["deadline"] - timed_world.clock.timestamp() + 1)
    stale = _call(timed_world, old)
    assert stale.status_code == 200 and stale.json() == {"action": "ignored", "reason": "stale"}
    timed_world.clock.advance(15 * 60)
    ended = _call(timed_world, new)
    assert ended.json()["action"] == "ended"
    assert timed_world.events.of_type(ExamEnded)[0].reason == "timer"
    again = _call(timed_world, new)
    assert again.json() == {"action": "ignored", "reason": "already_ended"}
    assert len(timed_world.events.of_type(ExamEnded)) == 1


def test_an_early_call_relays_instead_of_ending(timed_world: ExamWorld, qstash: QStashRecorder) -> None:
    timed_world.create(settings={"timed": True, "durationMinutes": 30})
    timed_world.start()
    booked = qstash.bodies()[0]
    timed_world.clock.advance(60)
    assert _call(timed_world, booked).json()["action"] == "relayed"
    assert len(qstash.requests) == 2 and timed_world.mentor.get(timed_world.url("/status")).json()["status"] == "live"


def test_deadlines_beyond_six_days_are_booked_in_hops(timed_world: ExamWorld, qstash: QStashRecorder) -> None:
    timed_world.create(settings={"timed": True, "durationMinutes": 60})
    start_at = int(timed_world.clock.timestamp()) + 21 * 86400
    timed_world.mentor.put(timed_world.url("/schedule"), json={"startAt": start_at, "confirmed": True})
    deadline = start_at + 3600 + 120
    assert qstash.bodies() == [{"roomId": timed_world.room, "deadline": deadline}]
    assert qstash.requests[0].headers["upstash-delay"] == f"{MAX_HOP_SECONDS}s"
    hops = 1
    while True:
        timed_world.clock.advance(MAX_HOP_SECONDS)
        result = _call(timed_world, {"roomId": timed_world.room, "deadline": deadline}).json()
        if result["action"] != "relayed":
            break
        hops += 1
        assert len(qstash.requests) == hops
    assert hops == 4                                   # 6 + 6 + 6 + 3 days
    assert result["action"] == "ended"
    status = timed_world.mentor.get(timed_world.url("/status")).json()
    assert status["status"] == "ended"


def test_a_live_setting_change_keeps_the_existing_booking(timed_world: ExamWorld, qstash: QStashRecorder) -> None:
    timed_world.create(settings={"timed": True, "durationMinutes": 30})
    timed_world.paper(MCQ)
    timed_world.start()
    timed_world.mentor.patch(timed_world.url("/settings"), json={"maxFullscreenExits": 9})
    assert len(qstash.requests) == 1                   # same deadline: already booked


def test_booking_failures_never_break_the_request(timed_world: ExamWorld, qstash: QStashRecorder) -> None:
    qstash.fail = True
    timed_world.create(settings={"timed": True, "durationMinutes": 30})
    assert timed_world.start()["status"] == "live"
    assert len(qstash.requests) == 1


def test_webhook_rejects_bad_signatures_and_payloads(timed_world: ExamWorld) -> None:
    timed_world.create(settings={"timed": True})
    body = {"roomId": timed_world.room, "deadline": 1}
    anonymous = timed_world.harness.anonymous()
    assert anonymous.post(WEBHOOK, json=body).status_code == 401
    forged = _call(timed_world, body, key="wrong-key")
    assert forged.status_code == 401 and forged.json()["error"]["code"] == "INVALID_SIGNATURE"
    assert _call(timed_world, body, iss="someone").status_code == 401
    assert _call(timed_world, body, key=NEXT_KEY).status_code == 200            # key rotation
    tampered_raw = json.dumps(body).encode()
    token = sign(b"other body", now=timed_world.clock.timestamp())
    assert anonymous.post(WEBHOOK, content=tampered_raw, headers={"Upstash-Signature": token}).status_code == 401
    assert _call(timed_world, {"roomId": "", "deadline": 0}).json() == {"action": "ignored", "reason": "bad_payload"}
    assert _call(timed_world, {"roomId": "00000000000", "deadline": 5}).json()["reason"] == "room_gone"
    raw = b"[1, 2]"
    response = anonymous.post(WEBHOOK, content=raw, headers={
        "Upstash-Signature": sign(raw, now=timed_world.clock.timestamp())})
    assert response.status_code == 422


def test_webhook_is_closed_without_signing_keys() -> None:
    world = ExamWorld()
    world.create()
    raw = json.dumps({"roomId": world.room, "deadline": 1}).encode()
    response = world.harness.anonymous().post(WEBHOOK, content=raw, headers={
        "Upstash-Signature": sign(raw, now=world.clock.timestamp())})
    assert response.status_code == 401


def test_without_qstash_reads_still_end_the_exam(world: ExamWorld) -> None:
    world.create(settings={"timed": True, "durationMinutes": 5})
    world.start()
    world.clock.advance(5 * 60 + 121)
    assert world.mentor.get(world.url("/status")).json()["status"] == "ended"


def test_signature_verifier_time_claims() -> None:
    clock = FrozenClock()
    verifier = UpstashSignatureVerifier((CURRENT_KEY, ""), clock)
    now = clock.timestamp()
    assert verifier.verify(sign(b"x", now=now), b"x")
    assert not verifier.verify(sign(b"x", now=now, exp=now - 120), b"x")
    assert verifier.verify(sign(b"x", now=now, exp=now - 30), b"x")              # within the skew
    assert not verifier.verify(sign(b"x", now=now, nbf=now + 120), b"x")
    assert not verifier.verify("not-a-jwt", b"x")
    assert not UpstashSignatureVerifier(("", ""), clock).verify(sign(b"x", now=now), b"x")
