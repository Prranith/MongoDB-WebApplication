"""Assistant errors.

User-facing errors are AppError subclasses. Provider failures are internal
signals between adapters and the fallback chain; they carry the provider name
and an HTTP status or short reason, never keys or response bodies.
"""

from __future__ import annotations

import math

from codeleaf.common.errors import PayloadTooLarge, ServiceUnavailable, UpstreamFailed, ValidationFailed


# User-facing ------------------------------------------------------------------
class EmptyCode(ValidationFailed):
    def __init__(self) -> None:
        super().__init__("Open a file or write code before asking CodeLeaf AI.")


class EmptyMessage(ValidationFailed):
    def __init__(self) -> None:
        super().__init__("Write a question or a request first.")


class CodeTooLarge(PayloadTooLarge):
    def __init__(self, limit: int) -> None:
        super().__init__("This file is too large for one AI review.", details={"limit": limit})


class NoProviderConfigured(ServiceUnavailable):
    code = "AI_NOT_CONFIGURED"

    def __init__(self) -> None:
        super().__init__("CodeLeaf AI is not configured on this server.")


class AllProvidersUnavailable(ServiceUnavailable):
    def __init__(self, attempts: list[str]) -> None:
        super().__init__("All configured AI providers are temporarily unavailable ("
                         + "; ".join(attempts) + ").", details={"attempts": attempts})


class ProviderRejected(UpstreamFailed):
    def __init__(self, attempts: list[str], *, status: int = 0, retry_after: float | None = None) -> None:
        super().__init__("AI request failed (" + "; ".join(attempts) + ").", details={"attempts": attempts})
        self.provider_status = status
        self.retry_after = retry_after


# A conversation turn: the user reads these in the panel, so they say what to do and name no provider.
class AssistantBusy(ServiceUnavailable):
    code = "AI_BUSY"

    def __init__(self, retry_after: float | None = None) -> None:
        wait = max(1, math.ceil(retry_after)) if retry_after else 15
        super().__init__("CodeLeaf AI is answering many people right now.", details={"retryAfter": wait})


class AssistantUnavailable(ServiceUnavailable):
    code = "AI_UNAVAILABLE"

    def __init__(self) -> None:
        super().__init__("CodeLeaf AI did not answer. Please try again.")


class TooMuchToRead(PayloadTooLarge):
    code = "AI_FILE_TOO_LARGE"

    def __init__(self) -> None:
        super().__init__("This file is too long to read at once. Select the part you want help with and ask again.")


class TurnCancelled(Exception):
    """The user pressed Stop or left; nobody is waiting for the answer."""


# Provider signals (internal) ------------------------------------------------------
class ProviderError(Exception):
    def __init__(self, provider: str, reason: str) -> None:
        super().__init__(f"{provider}: {reason}")
        self.provider = provider
        self.reason = reason

    def describe(self) -> str:
        return f"{self.provider}: {self.reason}"


class ProviderHttpError(ProviderError):
    """The provider answered with an HTTP error status."""

    def __init__(self, provider: str, status: int, *, retry_after: float | None = None) -> None:
        super().__init__(provider, f"HTTP {status}")
        self.status = status
        self.retry_after = retry_after


class ProviderUnavailable(ProviderError):
    """Timeout, network failure, unreadable reply or a full throttle."""
