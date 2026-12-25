"""Gmail API delivery with an OAuth refresh token.

The access token is cached until shortly before it expires instead of being
refreshed for every message.
"""

from __future__ import annotations

import base64
import threading

import httpx

from codeleaf.common.clock import Clock
from codeleaf.contracts.notification import DeliveryFailed, EmailMessage
from codeleaf.services.notification.infrastructure.mime import compose_mime

TOKEN_URL = "https://oauth2.googleapis.com/token"
SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
_TOKEN_ERRORS = {
    "invalid_grant": "the Gmail authorization expired or was revoked; generate a new GOOGLE_REFRESH_TOKEN",
    "invalid_client": "the Google OAuth client credentials are invalid; check GOOGLE_CLIENT_ID/SECRET",
}


class GmailApiTransport:
    name = "gmail_api"

    def __init__(self, *, client_id: str, client_secret: str, refresh_token: str, sender: str, from_name: str,
                 clock: Clock, timeout: float = 15.0, client: httpx.Client | None = None) -> None:
        self._client_id = client_id
        self._client_secret = client_secret
        self._refresh_token = refresh_token
        self._sender = sender
        self._from_name = from_name
        self._clock = clock
        self._http = client or httpx.Client(timeout=timeout)
        self._token: tuple[str, float] | None = None
        self._lock = threading.Lock()

    def send(self, message: EmailMessage) -> None:
        mime = compose_mime(message, sender=self._sender, from_name=self._from_name)
        raw = base64.urlsafe_b64encode(mime.as_bytes()).decode("ascii").rstrip("=")
        try:
            response = self._http.post(SEND_URL, json={"raw": raw},
                                       headers={"Authorization": f"Bearer {self._access_token()}"})
        except httpx.HTTPError as exc:
            raise DeliveryFailed(f"Gmail API request failed ({type(exc).__name__})") from exc
        if response.status_code == 401:
            self._token = None
        if response.status_code not in (200, 201):
            raise DeliveryFailed(f"Gmail API rejected the message (HTTP {response.status_code})")

    def _access_token(self) -> str:
        with self._lock:
            now = self._clock.timestamp()
            if self._token and self._token[1] > now:
                return self._token[0]
            try:
                response = self._http.post(TOKEN_URL, data={
                    "client_id": self._client_id, "client_secret": self._client_secret,
                    "refresh_token": self._refresh_token, "grant_type": "refresh_token"})
            except httpx.HTTPError as exc:
                raise DeliveryFailed(f"Gmail OAuth token request failed ({type(exc).__name__})") from exc
            body = _json(response)
            if response.status_code != 200 or not body.get("access_token"):
                reason = _TOKEN_ERRORS.get(str(body.get("error", "")), f"HTTP {response.status_code}")
                raise DeliveryFailed(f"Gmail OAuth token request failed: {reason}")
            lifetime = float(body.get("expires_in") or 3600)
            self._token = (str(body["access_token"]), now + max(60.0, lifetime - 120.0))
            return self._token[0]


def _json(response: httpx.Response) -> dict:
    try:
        body = response.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}
