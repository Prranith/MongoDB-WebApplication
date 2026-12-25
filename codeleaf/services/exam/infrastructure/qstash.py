"""Upstash QStash: delayed wake-up calls that end timed exams on time.

A serverless function only runs while it answers a request, so nothing on the
server can "fire at 10:02". QStash can: it calls our webhook after a delay.
Without QSTASH_TOKEN (or without a public https URL) :class:`NullTimerScheduler`
is used and the first read after the deadline still ends the exam.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json

import httpx

from codeleaf.common.clock import Clock
from codeleaf.common.errors import UpstreamFailed

TIMER_PATH = "/api/v1/webhooks/exam-timer"
_CLOCK_SKEW_SECONDS = 60


class NullTimerScheduler:
    configured = False

    def publish(self, room_id: str, deadline: int, delay_seconds: int) -> str:
        return ""


class QStashTimerScheduler:
    configured = True

    def __init__(self, *, token: str, qstash_url: str, public_base_url: str,
                 client: httpx.Client | None = None, timeout: float = 8.0) -> None:
        self._token = token
        self._endpoint = f"{qstash_url.rstrip('/')}/v2/publish/{public_base_url.rstrip('/')}{TIMER_PATH}"
        self._client = client or httpx.Client(timeout=timeout)

    def publish(self, room_id: str, deadline: int, delay_seconds: int) -> str:
        try:
            response = self._client.post(
                self._endpoint,
                content=json.dumps({"roomId": room_id, "deadline": deadline}),
                headers={"Authorization": f"Bearer {self._token}", "Content-Type": "application/json",
                         "Upstash-Delay": f"{max(0, int(delay_seconds))}s", "Upstash-Retries": "3"})
        except httpx.HTTPError as exc:
            raise UpstreamFailed("The exam timer could not be booked") from exc
        if response.status_code >= 300:
            raise UpstreamFailed("The exam timer could not be booked",
                                 details={"status": response.status_code})
        try:
            return str(response.json().get("messageId") or "")
        except ValueError:
            return ""


class UpstashSignatureVerifier:
    """Checks the ``Upstash-Signature`` JWT (HS256) against the current or next key."""

    def __init__(self, keys: tuple[str, ...], clock: Clock) -> None:
        self._keys = tuple(k for k in keys if k)
        self._clock = clock

    def verify(self, token: str, body: bytes) -> bool:
        parts = (token or "").split(".")
        if len(parts) != 3 or not self._keys:
            return False
        try:
            header = json.loads(_b64decode(parts[0]))
            claims = json.loads(_b64decode(parts[1]))
            signature = _b64decode(parts[2])
        except (ValueError, TypeError):
            return False
        if not isinstance(header, dict) or header.get("alg") != "HS256" or not isinstance(claims, dict):
            return False
        signed = f"{parts[0]}.{parts[1]}".encode()
        if not any(hmac.compare_digest(hmac.new(k.encode(), signed, hashlib.sha256).digest(), signature)
                   for k in self._keys):
            return False
        now = self._clock.timestamp()
        if claims.get("iss") != "Upstash":
            return False
        if _number(claims.get("exp")) and now > _number(claims.get("exp")) + _CLOCK_SKEW_SECONDS:
            return False
        if _number(claims.get("nbf")) and now < _number(claims.get("nbf")) - _CLOCK_SKEW_SECONDS:
            return False
        expected = base64.urlsafe_b64encode(hashlib.sha256(body or b"").digest()).decode().rstrip("=")
        return hmac.compare_digest(str(claims.get("body") or "").rstrip("="), expected)


def _b64decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _number(value) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0
