"""Wake-up calls that end timed exams on time, through Upstash QStash.

A Vercel function only runs while it answers a request, so nothing on the
server can "fire at 10:02". QStash can: we hand it a URL and a delay, and it
calls that URL when the delay is over.

* ``arm(room_id)`` books one call for the exam's deadline (end + grace). It is
  safe to call any number of times: the booked deadline is stored on the room
  and an identical booking is not sent twice.
* QStash holds a message for at most ~7 days on the free plan, so an exam
  further away is booked in hops ("relay"): each hop that arrives early just
  books the next hop, until the final one lands on the deadline.
* ``handle(body)`` runs for every call. A call whose deadline no longer matches
  the room (schedule or time limit changed, exam ended by hand, room deleted)
  does nothing, so stale messages are harmless.

Everything here is optional: without QSTASH_TOKEN nothing is booked and the
page-poll check in RoomService.auto_end_if_over still ends the exam.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time

import requests

from utils.logger import get_logger
from services.shared.redis_client import hgetall, redis_cmd, room_key

log = get_logger(__name__)

GRACE_SECONDS = 120              # same grace as RoomService.AUTO_END_GRACE_SECONDS
MAX_HOP_SECONDS = 6 * 24 * 3600  # below QStash's 7-day delay limit on the free plan
TIMER_PATH = "/api/exam/timer"
DEFAULT_QSTASH_URL = "https://qstash.upstash.io"


def configured() -> bool:
    return bool((os.getenv("QSTASH_TOKEN") or "").strip())


def _int(value) -> int:
    try:
        return int(float(value or 0))
    except (TypeError, ValueError):
        return 0


def deadline_for(meta: dict) -> int:
    """When a timed exam must be closed (end + grace), or 0 when nothing to book."""
    if not meta or str(meta.get("timed") or "") != "1":
        return 0
    status = meta.get("status") or "waiting"
    duration = _int(meta.get("duration"))
    if duration <= 0:
        return 0
    if status == "live":
        start = _int(meta.get("startedAt"))
    elif status == "waiting" and str(meta.get("scheduleReady") or "") == "1":
        start = _int(meta.get("scheduledStartAt"))  # a confirmed schedule
    else:
        return 0
    return start + duration * 60 + GRACE_SECONDS if start else 0


def _base_url(meta: dict, base_url: str = "") -> str:
    for candidate in (os.getenv("PUBLIC_APP_URL"), base_url, meta.get("mailBaseUrl"), os.getenv("APP_BASE_URL")):
        value = str(candidate or "").strip().rstrip("/")
        if value.startswith("https://"):
            return value
    return ""  # QStash cannot call localhost / plain http


def arm(room_id: str, base_url: str = "", now: int | None = None) -> dict:
    """Book (or re-book) the wake-up for this room's deadline. Never raises."""
    try:
        return _arm(room_id, base_url, now)
    except Exception as exc:  # booking is best effort; polls still end the exam
        log.warning("exam_timer_arm_failed", room_id=room_id, error=str(exc)[:300])
        return {"armed": False, "reason": "error"}


def _arm(room_id: str, base_url: str, now: int | None) -> dict:
    if not configured():
        return {"armed": False, "reason": "not_configured"}
    meta = hgetall(room_key(room_id))
    deadline = deadline_for(meta)
    if not deadline:
        return {"armed": False, "reason": "nothing_to_book"}
    now = int(now if now is not None else time.time())
    hop_at = min(deadline, now + MAX_HOP_SECONDS)
    # The same deadline already booked with a hop still ahead: nothing to do.
    if _int(meta.get("timerDeadline")) == deadline and _int(meta.get("timerHopAt")) > now:
        return {"armed": True, "reason": "already_booked", "deadline": deadline}
    root = _base_url(meta, base_url)
    if not root:
        return {"armed": False, "reason": "no_public_url"}
    message_id = _publish(f"{root}{TIMER_PATH}", {"roomId": room_id, "deadline": deadline}, max(0, hop_at - now))
    redis_cmd([["HSET", room_key(room_id), "timerDeadline", str(deadline), "timerHopAt", str(hop_at),
                "timerMessageId", str(message_id or "")]])
    log.info("exam_timer_armed", room_id=room_id, deadline=deadline, hop_at=hop_at)
    return {"armed": True, "deadline": deadline, "hopAt": hop_at}


def _publish(destination: str, payload: dict, delay_seconds: int) -> str:
    qstash = (os.getenv("QSTASH_URL") or DEFAULT_QSTASH_URL).strip().rstrip("/")
    response = requests.post(
        f"{qstash}/v2/publish/{destination}",
        data=json.dumps(payload),
        headers={
            "Authorization": f"Bearer {os.getenv('QSTASH_TOKEN', '').strip()}",
            "Content-Type": "application/json",
            "Upstash-Delay": f"{int(delay_seconds)}s",
            "Upstash-Retries": "3",
        },
        timeout=8,
    )
    if response.status_code >= 300:
        raise RuntimeError(f"QStash HTTP {response.status_code}: {response.text[:200]}")
    try:
        return str(response.json().get("messageId") or "")
    except ValueError:
        return ""


# ── Incoming calls ─────────────────────────────────────────────────────────

def _b64url_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def verify_signature(token: str, body: bytes, now: int | None = None) -> bool:
    """Check QStash's ``Upstash-Signature`` JWT against the current or next key."""
    token = str(token or "")
    parts = token.split(".")
    if len(parts) != 3:
        return False
    keys = [k.strip() for k in (os.getenv("QSTASH_CURRENT_SIGNING_KEY"), os.getenv("QSTASH_NEXT_SIGNING_KEY")) if k and k.strip()]
    signed = f"{parts[0]}.{parts[1]}".encode()
    try:
        signature = _b64url_decode(parts[2])
    except Exception:
        return False
    if not any(hmac.compare_digest(hmac.new(k.encode(), signed, hashlib.sha256).digest(), signature) for k in keys):
        return False
    try:
        claims = json.loads(_b64url_decode(parts[1]))
    except Exception:
        return False
    now = int(now if now is not None else time.time())
    if claims.get("iss") != "Upstash":
        return False
    if _int(claims.get("exp")) and now > _int(claims.get("exp")) + 60:
        return False
    if _int(claims.get("nbf")) and now < _int(claims.get("nbf")) - 60:
        return False
    expected = base64.urlsafe_b64encode(hashlib.sha256(body or b"").digest()).decode().rstrip("=")
    return hmac.compare_digest(str(claims.get("body") or "").rstrip("="), expected)


def handle(payload: dict, now: int | None = None) -> dict:
    """Process one wake-up call (already verified). Returns what happened."""
    room_id = str((payload or {}).get("roomId") or "").strip()
    booked = _int((payload or {}).get("deadline"))
    if not room_id or not booked:
        return {"action": "ignored", "reason": "bad_payload"}
    meta = hgetall(room_key(room_id))
    if not meta:
        return {"action": "ignored", "reason": "room_gone"}
    if (meta.get("status") or "waiting") == "ended":
        return {"action": "ignored", "reason": "already_ended"}
    if deadline_for(meta) != booked:
        return {"action": "ignored", "reason": "stale"}   # schedule/time limit changed since booking
    now = int(now if now is not None else time.time())
    if now < booked - 5:
        # An early relay hop: book the next one.
        redis_cmd([["HDEL", room_key(room_id), "timerHopAt"]])
        result = arm(room_id, now=now)
        return {"action": "relayed", **result}

    from services.exam.room_service import RoomService
    from services.shared.redis_client import start_room_if_due

    if (meta.get("status") or "waiting") == "waiting":
        start_room_if_due(room_id, now)   # nobody opened it: start it at its scheduled time first
        meta = hgetall(room_key(room_id))
    ended_at = RoomService.auto_end_if_over(room_id, meta.get("status"), meta.get("startedAt"), meta.get("timed"), meta.get("duration"), now=now)
    return {"action": "ended" if ended_at else "ignored", "endedAt": ended_at, "reason": None if ended_at else "not_due"}
