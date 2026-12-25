"""Assistant errors.

User-facing errors are AppError subclasses. Provider failures are internal
signals between adapters and the fallback chain; they carry the provider name
and an HTTP status or short reason, never keys or response bodies.
"""

from __future__ import annotations

from codeleaf.common.errors import PayloadTooLarge, ServiceUnavailable, UpstreamFailed, ValidationFailed


# User-facing ------------------------------------------------------------------
class EmptyCode(ValidationFailed):
    def __init__(self) -> None:
        super().__init__("Open a file or write code before asking CodeLeaf AI.")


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
    def __init__(self, attempts: list[str]) -> None:
        super().__init__("AI request failed (" + "; ".join(attempts) + ").", details={"attempts": attempts})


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

    def __init__(self, provider: str, status: int) -> None:
        super().__init__(provider, f"HTTP {status}")
        self.status = status


class ProviderUnavailable(ProviderError):
    """Timeout, network failure, unreadable reply or a full throttle."""
