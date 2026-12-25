from __future__ import annotations

from dataclasses import dataclass, field

from codeleaf.common.config import Env

DEFAULT_QSTASH_URL = "https://qstash.upstash.io"


@dataclass(frozen=True)
class ExamConfig:
    database: str = "codeleaf_exam"
    max_students: int = 5000
    retention_seconds: int = 86400
    retention_touch_seconds: int = 900
    leaderboard_cache_seconds: float = 2.0
    warmup_timeout_seconds: float = 20.0
    job_wait_seconds: float = 25.0
    qstash_token: str = field(default="", repr=False)
    qstash_url: str = DEFAULT_QSTASH_URL
    qstash_current_signing_key: str = field(default="", repr=False)
    qstash_next_signing_key: str = field(default="", repr=False)

    @classmethod
    def from_env(cls, env: Env) -> ExamConfig:
        return cls(
            database=env.str("EXAM_DB_NAME", default="codeleaf_exam"),
            max_students=env.int("EXAM_MAX_STUDENTS", default=5000, minimum=1, maximum=100_000),
            retention_seconds=env.int("ROOM_RETENTION_SECONDS", default=86400, minimum=3600),
            retention_touch_seconds=env.int("ROOM_RETENTION_TOUCH_SECONDS", default=900, minimum=60),
            warmup_timeout_seconds=env.float("EXAM_WARMUP_SECONDS", default=20.0, minimum=0.0, maximum=60.0),
            job_wait_seconds=env.float("EXAM_JOB_WAIT_SECONDS", default=25.0, minimum=0.0, maximum=55.0),
            qstash_token=env.str("QSTASH_TOKEN"),
            qstash_url=env.str("QSTASH_URL", default=DEFAULT_QSTASH_URL).rstrip("/"),
            qstash_current_signing_key=env.str("QSTASH_CURRENT_SIGNING_KEY"),
            qstash_next_signing_key=env.str("QSTASH_NEXT_SIGNING_KEY"),
        )
