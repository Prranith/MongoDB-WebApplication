from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.config import Env


@dataclass(frozen=True)
class GradingConfig:
    detail_chars: int = 10_000   # per field of a sample case, and for the error text
    reveal_lines: int = 5        # a revealed hidden case shows at most this many lines ...
    reveal_chars: int = 200      # ... and this many characters per field

    @classmethod
    def from_env(cls, env: Env) -> GradingConfig:
        return cls(
            detail_chars=env.int("GRADING_DETAIL_CHARS", default=10_000, minimum=200, maximum=100_000),
            reveal_lines=env.int("GRADING_REVEAL_LINES", default=5, minimum=1, maximum=50),
            reveal_chars=env.int("GRADING_REVEAL_CHARS", default=200, minimum=20, maximum=2_000),
        )
