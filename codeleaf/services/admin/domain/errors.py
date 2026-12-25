"""Admin-specific errors (mapped to HTTP by the platform)."""

from __future__ import annotations

from codeleaf.common.errors import Forbidden, ServiceUnavailable, Unauthorized


class AdminAuthRequired(Unauthorized):
    code = "ADMIN_AUTH_REQUIRED"

    def __init__(self, message: str = "Administrator sign-in required") -> None:
        super().__init__(message)


class InvalidAdminCredentials(Unauthorized):
    code = "ADMIN_INVALID_CREDENTIALS"

    def __init__(self) -> None:
        super().__init__("Invalid administrator credentials")


class AdminForbidden(Forbidden):
    code = "ADMIN_FORBIDDEN"

    def __init__(self, message: str = "Your administrator role does not allow this action") -> None:
        super().__init__(message)


class AdminCsrfFailed(Forbidden):
    code = "ADMIN_CSRF_FAILED"

    def __init__(self) -> None:
        super().__init__("Administrator CSRF validation failed")


class AdminNotConfigured(ServiceUnavailable):
    code = "ADMIN_NOT_CONFIGURED"

    def __init__(self) -> None:
        super().__init__("Administrator credentials are not configured on the server")


class FeatureNotEnabled(ServiceUnavailable):
    """A console section whose backing service is not enabled."""

    def __init__(self, service: str) -> None:
        super().__init__(f"The {service} service is not enabled", details={"service": service})
