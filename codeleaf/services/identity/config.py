from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.config import Env


@dataclass(frozen=True)
class IdentityConfig:
    database: str = "codeleaf_auth"
    otp_ttl_minutes: int = 10
    otp_max_attempts: int = 5
    reset_ttl_minutes: int = 30
    min_password_length: int = 10
    principal_cache_seconds: float = 15.0
    last_seen_interval_seconds: int = 300
    audit_retention_days: int = 180
    college_cache_seconds: float = 300.0

    @classmethod
    def from_env(cls, env: Env) -> IdentityConfig:
        return cls(
            database=env.str("AUTH_DB_NAME", default="codeleaf_auth"),
            otp_ttl_minutes=env.int("AUTH_OTP_TTL_MINUTES", default=10, minimum=5, maximum=60),
            otp_max_attempts=env.int("AUTH_OTP_MAX_ATTEMPTS", default=5, minimum=3, maximum=10),
        )
