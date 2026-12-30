from __future__ import annotations

from dataclasses import dataclass, field

from codeleaf.common.config import Env


@dataclass(frozen=True)
class AnalyticsConfig:
    upstash_url: str = ""
    upstash_token: str = field(default="", repr=False)
    #: Two missed heartbeats (web/js/core/api.js sends one every 4 minutes) and a visitor has left.
    active_window_seconds: int = 600
    database: str = "codeleaf_analytics"

    @property
    def uses_upstash(self) -> bool:
        return bool(self.upstash_url and self.upstash_token)

    @classmethod
    def from_env(cls, env: Env) -> "AnalyticsConfig":
        # Credentials come only from the environment; there are no defaults.
        return cls(
            upstash_url=env.str("UPSTASH_REDIS_REST_URL").rstrip("/"),
            upstash_token=env.str("UPSTASH_REDIS_REST_TOKEN"),
            active_window_seconds=env.int("ANALYTICS_ACTIVE_WINDOW_SECONDS", default=600, minimum=15, maximum=3600),
            database=env.str("ANALYTICS_DB_NAME", default="codeleaf_analytics"),
        )
