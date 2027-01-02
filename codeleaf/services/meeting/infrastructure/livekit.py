"""``MediaServer`` on LiveKit (LiveKit Cloud or a self-hosted server; only the address and key differ).

Access is an HS256 JSON Web Token signed here with the API secret, which never
leaves the backend. LiveKit learns no names, accounts or meeting numbers: a
participant is its random peer id, a room is a keyed hash of the number.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from typing import Any

import httpx

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.services.meeting.application.media import MediaSession

log = get_logger(__name__)

#: Only needed while connecting; a connected browser gets its renewals from LiveKit itself.
TOKEN_SECONDS = 120
#: Clocks of two machines differ a little.
CLOCK_LEEWAY_SECONDS = 30
SOURCES = ["camera", "microphone", "screen_share", "screen_share_audio"]


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


class LiveKitServer:
    def __init__(self, *, url: str, api_key: str, api_secret: str, clock: Clock,
                 transport: httpx.BaseTransport | None = None) -> None:
        self._url = url.rstrip("/")
        self._key = api_key
        self._secret = api_secret.encode("utf-8")
        self._clock = clock
        self._transport = transport

    def session(self, room_id: str, peer: str) -> MediaSession:
        return MediaSession(url=self._url, token=self._token(
            {"room": self.room_name(room_id), "roomJoin": True, "canPublish": True, "canSubscribe": True,
             "canPublishData": True, "canUpdateOwnMetadata": False, "canPublishSources": SOURCES}, subject=peer))

    def remove(self, room_id: str, peer: str) -> None:
        self._admin("RemoveParticipant", room_id, {"room": self.room_name(room_id), "identity": peer},
                    {"roomAdmin": True, "room": self.room_name(room_id)})

    def close(self, room_id: str) -> None:
        self._admin("DeleteRoom", room_id, {"room": self.room_name(room_id)}, {"roomCreate": True})

    def room_name(self, room_id: str) -> str:
        return "m-" + hmac.new(self._secret, f"meeting:{room_id}".encode(), hashlib.sha256).hexdigest()[:32]

    def _token(self, grant: dict[str, Any], *, subject: str = "") -> str:
        now = int(self._clock.now().timestamp())
        claims = {"iss": self._key, "nbf": now - CLOCK_LEEWAY_SECONDS, "exp": now + TOKEN_SECONDS, "video": grant}
        if subject:
            claims["sub"] = subject
        body = ".".join(_b64(json.dumps(part, separators=(",", ":")).encode("utf-8"))
                        for part in ({"alg": "HS256", "typ": "JWT"}, claims))
        return f"{body}.{_b64(hmac.new(self._secret, body.encode('ascii'), hashlib.sha256).digest())}"

    def _admin(self, method: str, room_id: str, body: dict[str, Any], grant: dict[str, Any]) -> None:
        address = "http" + self._url.removeprefix("ws") if self._url.startswith("ws") else self._url
        try:
            with httpx.Client(timeout=3.0, transport=self._transport) as client:
                answer = client.post(f"{address}/twirp/livekit.RoomService/{method}", json=body,
                                     headers={"Authorization": f"Bearer {self._token(grant)}"})
            if answer.status_code not in (200, 404):   # 404: that room or person is not there any more
                log.warning("meeting_media_server_refused", method=method, room_id=room_id, status=answer.status_code)
        except httpx.HTTPError as error:
            log.warning("meeting_media_server_unreachable", method=method, room_id=room_id, error=type(error).__name__)
