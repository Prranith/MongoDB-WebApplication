from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from codeleaf.common.config import Env

SNIPPETS_FILE = Path(__file__).resolve().parent / "data" / "snippets.json"


@dataclass(frozen=True)
class MongoPlaygroundConfig:
    concurrency: int = 4
    queue_timeout_seconds: float = 15.0
    query_timeout_seconds: float = 5.0
    max_query_chars: int = 100_000
    max_custom_collections: int = 20
    max_custom_documents: int = 5000
    schema_sample_size: int = 100
    snippets_file: Path = SNIPPETS_FILE

    @classmethod
    def from_env(cls, env: Env) -> "MongoPlaygroundConfig":
        return cls(
            concurrency=env.int("QUERY_EXECUTION_CONCURRENCY", default=4, minimum=1, maximum=64),
            queue_timeout_seconds=env.float("QUERY_EXECUTION_QUEUE_TIMEOUT", default=15.0, minimum=0.1,
                                            maximum=120.0),
            query_timeout_seconds=env.float("MONGO_QUERY_TIMEOUT_SECONDS", default=5.0, minimum=0.1, maximum=60.0),
        )
