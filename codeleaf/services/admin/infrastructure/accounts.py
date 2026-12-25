"""Administrator accounts configured through environment variables."""

from __future__ import annotations

from codeleaf.common.ids import constant_time_equals
from codeleaf.services.admin.domain.model import AdminAccount
from codeleaf.services.admin.domain.roles import Role

# A well-formed hash nobody can match; used for equal timing when no account exists.
_UNMATCHABLE = "pbkdf2:sha256:1000$x$" + "0" * 64


class EnvAccountDirectory:
    """One administrator from ``ADMIN_EMAIL`` / ``ADMIN_PASSWORD_HASH`` / ``ADMIN_ROLE``.

    Another directory (e.g. several accounts from ``ADMIN_ACCOUNTS``) can
    replace it without touching the sign-in use case.
    """

    def __init__(self, email: str, password_hash: str, role: Role) -> None:
        self._account = AdminAccount(email.strip().lower(), password_hash, role) \
            if email.strip() and password_hash.strip() else None

    def is_configured(self) -> bool:
        return self._account is not None

    def find(self, email: str) -> AdminAccount | None:
        account = self._account
        if account is None or not constant_time_equals(email.strip().lower(), account.email):
            return None
        return account

    def reference_hash(self) -> str:
        return self._account.password_hash if self._account else _UNMATCHABLE
