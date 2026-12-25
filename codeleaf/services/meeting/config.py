from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.config import Env


@dataclass(frozen=True)
class MeetingConfig:
    database: str = "codeleaf_meeting"
    #: A room is deleted this long after its last activity (Mongo TTL).
    retention_seconds: int = 86400
    #: An emptied room is kept this long so a lone host can reload and rejoin (0 deletes at once).
    empty_grace_seconds: int = 45
    #: A same-account peer not seen for this long may be replaced by a new window (0 disables).
    stale_peer_seconds: int = 60
    #: Events kept per type (chat, reaction, participant).
    events_kept: int = 500
    #: Optimistic-concurrency attempts before answering MEETING_BUSY.
    update_attempts: int = 8

    @classmethod
    def from_env(cls, env: Env) -> MeetingConfig:
        return cls(
            database=env.str("MEETING_DB_NAME", default="codeleaf_meeting"),
            retention_seconds=env.int("MEETING_RETENTION_SECONDS", default=86400, minimum=300, maximum=30 * 86400),
            empty_grace_seconds=env.int("MEETING_EMPTY_GRACE_SECONDS", default=45, minimum=0, maximum=3600),
            stale_peer_seconds=env.int("MEETING_STALE_PEER_SECONDS", default=60, minimum=0, maximum=3600),
            events_kept=env.int("MEETING_EVENTS_KEPT", default=500, minimum=50, maximum=2000),
            update_attempts=env.int("MEETING_UPDATE_ATTEMPTS", default=8, minimum=2, maximum=20),
        )
