"""Rules for what happens when a handler returns or raises."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from codeleaf.common.errors import AppError
from codeleaf.contracts.jobs import JobError, JobRejected

#: Stored results are capped; a larger one fails the job.
RESULT_LIMIT_BYTES = 4 * 1024 * 1024

UNKNOWN_KIND = "UNKNOWN_JOB_KIND"
RESULT_TOO_LARGE = "RESULT_TOO_LARGE"
RESULT_INVALID = "RESULT_INVALID"
JOB_FAILED = "JOB_FAILED"


def unknown_kind(kind: str) -> JobError:
    return JobError(UNKNOWN_KIND, f"No handler is registered for job kind {kind!r}", 500)


def exhausted() -> JobError:
    return JobError(JOB_FAILED, "The server could not finish this job. Try again.", 500)


class FailurePolicy:
    """Classifies a handler exception.

    ``JobRejected`` and ``AppError`` are permanent: retrying cannot fix them,
    so the job fails at once with their code, message and status. Anything
    else is treated as transient and may be retried.
    """

    @staticmethod
    def permanent_error(exc: BaseException) -> JobError | None:
        if isinstance(exc, JobRejected):
            return JobError(exc.code, exc.message, exc.status)
        if isinstance(exc, AppError):
            return JobError(exc.code, exc.message, exc.status)
        return None

    @staticmethod
    def describe(exc: BaseException) -> str:
        """Operator-facing text (never shown to end users)."""
        return f"{type(exc).__name__}: {exc}"[:500]


@dataclass(frozen=True)
class RetryPolicy:
    """Linear backoff: wait ``backoff_seconds × attempt`` before the next try."""

    backoff_seconds: float = 5.0

    def delay(self, attempt: int) -> float:
        return self.backoff_seconds * max(1, attempt)

    @staticmethod
    def may_retry(attempt: int, max_attempts: int) -> bool:
        return attempt < max_attempts


class ResultTooLarge(ValueError):
    pass


class ResultInvalid(ValueError):
    pass


@dataclass(frozen=True)
class ResultCodec:
    """Results are stored as JSON text: any key is allowed and size is known.

    Values JSON cannot express (datetimes, ObjectIds) are stored as strings,
    and callers always receive the decoded form, so an inline result and a
    polled one are identical.
    """

    limit_bytes: int = RESULT_LIMIT_BYTES

    def encode(self, result: Any) -> str:
        try:
            text = json.dumps(result, default=str, separators=(",", ":"))
        except (TypeError, ValueError) as exc:
            raise ResultInvalid(str(exc)) from exc
        if len(text.encode("utf-8")) > self.limit_bytes:
            raise ResultTooLarge(f"result exceeds {self.limit_bytes} bytes")
        return text

    @staticmethod
    def decode(text: str | None) -> Any:
        return None if text is None else json.loads(text)

    def normalise(self, result: Any) -> tuple[str, Any]:
        """(stored text, value callers see) or raises ResultTooLarge / ResultInvalid."""
        text = self.encode(result)
        return text, json.loads(text)

    def failure(self, exc: ValueError) -> JobError:
        if isinstance(exc, ResultTooLarge):
            return JobError(RESULT_TOO_LARGE,
                            "The result was too large to keep. Try again with a smaller input or limit.", 422)
        return JobError(RESULT_INVALID, "The job produced a result that could not be stored.", 500)
