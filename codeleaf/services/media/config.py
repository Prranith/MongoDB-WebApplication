from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.config import Env


@dataclass(frozen=True)
class MediaConfig:
    database: str = "codeleaf_media"
    retention_days: int = 30
    sweep_interval_seconds: int = 3600

    @classmethod
    def from_env(cls, env: Env) -> "MediaConfig":
        return cls(
            database=env.str("MEDIA_DB_NAME", default="codeleaf_media"),
            retention_days=env.int("MEDIA_RETENTION_DAYS", default=30, minimum=1, maximum=3650),
            sweep_interval_seconds=env.int("MEDIA_SWEEP_INTERVAL_SECONDS", default=3600, minimum=60, maximum=86400),
        )
