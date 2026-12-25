"""Identity-specific failures. Each maps to an HTTP status through AppError."""

from __future__ import annotations

from codeleaf.common.errors import Conflict, Forbidden, Gone, ServiceUnavailable, Unauthorized, ValidationFailed


class InvalidCredentials(Unauthorized):
    code = "INVALID_CREDENTIALS"


class EmailNotVerified(Forbidden):
    code = "EMAIL_NOT_VERIFIED"


class AccountSuspended(Forbidden):
    code = "ACCOUNT_SUSPENDED"


class AccountExists(Conflict):
    code = "ACCOUNT_EXISTS"


class InvalidVerificationCode(ValidationFailed):
    code = "INVALID_CODE"


class VerificationExpired(Gone):
    code = "VERIFICATION_EXPIRED"


class InvalidResetToken(ValidationFailed):
    code = "RESET_TOKEN_INVALID"


class IncorrectCurrentPassword(ValidationFailed):
    code = "INCORRECT_PASSWORD"


class EmailUnavailable(ServiceUnavailable):
    """The verification email could not be handed to the mail transport."""
