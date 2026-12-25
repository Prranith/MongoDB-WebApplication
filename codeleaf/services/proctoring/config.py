from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.config import Env


@dataclass(frozen=True)
class ProctoringConfig:
    database: str = "codeleaf_proctoring"
    duplicate_window_seconds: float = 1.5
    retention_days: int = 7

    @classmethod
    def from_env(cls, env: Env) -> "ProctoringConfig":
        return cls(
            database=env.str("PROCTORING_DB_NAME", default="codeleaf_proctoring"),
            duplicate_window_seconds=env.float("PROCTORING_DUPLICATE_WINDOW_SECONDS", default=1.5,
                                               minimum=0.0, maximum=30.0),
            retention_days=env.int("PROCTORING_RETENTION_DAYS", default=7, minimum=1, maximum=90),
        )
