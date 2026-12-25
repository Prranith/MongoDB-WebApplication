"""Application error hierarchy.

Domain and application code raise these; the HTTP layer maps them to a status
code and the standard error envelope in one place
(``codeleaf.common.http.errors``). Nothing below the API layer knows about
HTTP status codes except through ``status`` here.
"""

from __future__ import annotations

from typing import Any


class AppError(Exception):
    """Base class for every expected, user-facing failure."""

    status: int = 400
    code: str = "BAD_REQUEST"

    def __init__(self, message: str, *, code: str | None = None, details: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.message = message
        if code is not None:
            self.code = code
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        body: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.details:
            body["details"] = self.details
        return body


class ValidationFailed(AppError):
    status = 422
    code = "VALIDATION_FAILED"


class Unauthorized(AppError):
    status = 401
    code = "AUTH_REQUIRED"


class Forbidden(AppError):
    status = 403
    code = "FORBIDDEN"


class NotFound(AppError):
    status = 404
    code = "NOT_FOUND"


class Conflict(AppError):
    status = 409
    code = "CONFLICT"


class Gone(AppError):
    status = 410
    code = "GONE"


class PayloadTooLarge(AppError):
    status = 413
    code = "PAYLOAD_TOO_LARGE"


class RateLimited(AppError):
    status = 429
    code = "RATE_LIMITED"

    def __init__(self, message: str, *, retry_after: float, code: str | None = None,
                 details: dict[str, Any] | None = None) -> None:
        super().__init__(message, code=code, details={**(details or {}), "retryAfter": round(retry_after, 2)})
        self.retry_after = retry_after


class UpstreamFailed(AppError):
    status = 502
    code = "UPSTREAM_FAILED"


class ServiceUnavailable(AppError):
    status = 503
    code = "SERVICE_UNAVAILABLE"
