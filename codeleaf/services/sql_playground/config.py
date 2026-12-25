from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.config import Env


@dataclass(frozen=True)
class SqlPlaygroundConfig:
    concurrency: int = 4
    queue_timeout_seconds: float = 15.0
    query_timeout_seconds: float = 3.0
    max_query_chars: int = 100_000

    @classmethod
    def from_env(cls, env: Env) -> "SqlPlaygroundConfig":
        return cls(
            concurrency=env.int("QUERY_EXECUTION_CONCURRENCY", default=4, minimum=1, maximum=64),
            queue_timeout_seconds=env.float("QUERY_EXECUTION_QUEUE_TIMEOUT", default=15.0, minimum=0.1,
                                            maximum=120.0),
            query_timeout_seconds=env.float("SQL_QUERY_TIMEOUT_SECONDS", default=3.0, minimum=0.1, maximum=30.0),
        )
