"""How the sound and video of a meeting travel: directly or through a media server.

In a **mesh** every browser sends its video to every other one: the shortest
way, but n people make n*(n-1) streams, so each uplink and processor is soon
full. Through an **SFU** (a selective forwarding unit) every browser sends once
and the server passes it on, which grows to large meetings.

The meeting itself carries the mode, so all browsers agree on it. It is decided
again on every join, heartbeat and departure, with a gap between the two limits:
one person coming and going must not switch the whole meeting back and forth.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum

from codeleaf.services.meeting.domain.model import Meeting


class MediaMode(StrEnum):
    MESH = "mesh"
    SFU = "sfu"


@dataclass(frozen=True)
class MediaModePolicy:
    """``sfu_from`` people or more use the media server; ``mesh_at`` or fewer go back to direct links."""

    available: bool = False
    sfu_from: int = 7
    mesh_at: int = 4
    #: A browser that crashed stays on the roster; it no longer counts after this long without a heartbeat.
    present_for: timedelta = timedelta(seconds=90)

    def apply(self, meeting: Meeting, at: datetime) -> None:
        meeting.media_mode = self._next(meeting.media_mode, self._present(meeting, at))

    def _next(self, current: str, count: int) -> MediaMode:
        if not self.available:
            return MediaMode.MESH
        if count >= self.sfu_from:
            return MediaMode.SFU
        if count <= min(self.mesh_at, self.sfu_from - 1):
            return MediaMode.MESH
        return MediaMode(current)

    def _present(self, meeting: Meeting, at: datetime) -> int:
        return sum(1 for p in meeting.participants.values() if p.last_seen >= at - self.present_for)
