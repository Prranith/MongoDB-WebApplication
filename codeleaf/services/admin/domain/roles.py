"""Administrator roles and what each may do."""

from __future__ import annotations

from collections.abc import Mapping
from enum import Enum
from types import MappingProxyType


class Permission(str, Enum):
    VIEW = "view"        # read every console section
    OPERATE = "operate"  # change state: sign users out, end exams, retune limits...
    ADMINISTER = "administer"  # switch whole features or the platform off, erase records in bulk


class Role(str, Enum):
    SUPER_ADMIN = "super_admin"
    OPERATIONS_ADMIN = "operations_admin"
    SUPPORT_ADMIN = "support_admin"
    AUDITOR = "auditor"

    def allows(self, permission: Permission) -> bool:
        return permission in _GRANTS[self]

    @classmethod
    def parse(cls, raw: str) -> Role:
        """The role named ``raw`` (case-insensitive); ``ValueError`` if unknown."""
        try:
            return cls((raw or "").strip().lower())
        except ValueError as exc:
            names = ", ".join(r.value for r in cls)
            raise ValueError(f"Unknown admin role {raw!r}; expected one of {names}") from exc


_GRANTS: Mapping[Role, frozenset[Permission]] = MappingProxyType({
    Role.SUPER_ADMIN: frozenset({Permission.VIEW, Permission.OPERATE, Permission.ADMINISTER}),
    Role.OPERATIONS_ADMIN: frozenset({Permission.VIEW, Permission.OPERATE}),
    Role.SUPPORT_ADMIN: frozenset({Permission.VIEW}),
    Role.AUDITOR: frozenset({Permission.VIEW}),
})
