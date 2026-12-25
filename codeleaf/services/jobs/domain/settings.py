"""Queue settings: the values, their limits and how operator changes are validated."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any

from codeleaf.common.errors import ValidationFailed


@dataclass(frozen=True)
class IntRange:
    low: int
    high: int

    def contains(self, value: int) -> bool:
        return self.low <= value <= self.high

    def clamp(self, value: int) -> int:
        return max(self.low, min(self.high, value))


#: Wire name -> allowed range for the whole-number settings.
INT_LIMITS: dict[str, IntRange] = {
    "slots": IntRange(1, 200),
    "leaseSeconds": IntRange(30, 600),
    "maxAttempts": IntRange(1, 10),
}
BOOL_FIELDS = ("enabled",)
FIELDS = (*INT_LIMITS, *BOOL_FIELDS)

_ATTRIBUTE = {"slots": "slots", "leaseSeconds": "lease_seconds", "maxAttempts": "max_attempts", "enabled": "enabled"}


@dataclass(frozen=True)
class QueueSettings:
    slots: int = 8
    lease_seconds: int = 90
    max_attempts: int = 3
    enabled: bool = True

    def to_wire(self) -> dict[str, Any]:
        return {name: getattr(self, attribute) for name, attribute in _ATTRIBUTE.items()}

    def overlaid(self, overrides: Mapping[str, Any]) -> QueueSettings:
        """These values with valid stored overrides applied; invalid ones are ignored."""
        values: dict[str, Any] = {}
        for name, value in overrides.items():
            if name in INT_LIMITS and _is_int(value):
                values[_ATTRIBUTE[name]] = INT_LIMITS[name].clamp(int(value))
            elif name in BOOL_FIELDS and isinstance(value, bool):
                values[_ATTRIBUTE[name]] = value
        return replace(self, **values)


def validate_changes(changes: Mapping[str, Any]) -> dict[str, Any]:
    """Operator changes, checked. ``None`` means "back to the default"."""
    problems: list[dict[str, str]] = []
    accepted: dict[str, Any] = {}
    for name, value in changes.items():
        if name not in FIELDS:
            problems.append({"field": name, "message": f"Unknown setting; expected one of {', '.join(FIELDS)}"})
        elif value is None:
            accepted[name] = None
        elif name in INT_LIMITS:
            limit = INT_LIMITS[name]
            if not _is_int(value) or not limit.contains(int(value)):
                problems.append({"field": name, "message": f"Must be a whole number from {limit.low} to {limit.high}"})
            else:
                accepted[name] = int(value)
        elif not isinstance(value, bool):
            problems.append({"field": name, "message": "Must be true or false"})
        else:
            accepted[name] = value
    if problems:
        message = problems[0]["message"] if len(problems) == 1 else "Some settings are invalid"
        raise ValidationFailed(message, details={"fields": problems})
    return accepted


def _is_int(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    return isinstance(value, float) and value.is_integer()
