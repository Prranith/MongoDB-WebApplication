"""Exam rules chosen by the mentor (time limit, proctoring, reveals)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, fields, replace
from typing import Any

from codeleaf.common.errors import ValidationFailed
from codeleaf.services.exam.domain.errors import ExamEndedError
from codeleaf.services.exam.domain.lifecycle import ExamStatus

#: name -> (minimum, maximum, default)
_NUMBER_RANGES: dict[str, tuple[int, int, int]] = {
    "duration_minutes": (1, 300, 60),
    "max_fullscreen_exits": (1, 20, 5),
    "max_copy_paste_attempts": (1, 50, 3),
}
_FLAGS = ("timed", "fullscreen_required", "block_copy_paste", "strict_proctoring", "reveal_hidden_failures")

#: The server reads these fresh on every use, so they may change during the exam.
LIVE_EDITABLE = frozenset({"max_fullscreen_exits", "max_copy_paste_attempts", "reveal_hidden_failures"})


@dataclass(frozen=True)
class ExamSettings:
    timed: bool = False
    duration_minutes: int = 60
    fullscreen_required: bool = False
    block_copy_paste: bool = False
    max_fullscreen_exits: int = 5
    max_copy_paste_attempts: int = 3
    reveal_hidden_failures: bool = False
    strict_proctoring: bool = False   # one tab switch, screenshot or window over the exam removes the student

    @classmethod
    def create(cls, values: Mapping[str, Any] | None = None) -> ExamSettings:
        return cls().changed(values or {})

    def changed(self, changes: Mapping[str, Any]) -> ExamSettings:
        """A copy with ``changes`` applied (``None`` values ignored), numbers clamped."""
        known = {f.name for f in fields(self)}
        unknown = [name for name in changes if name not in known]
        if unknown:
            raise ValidationFailed(f"Unknown setting: {unknown[0]}")
        updates: dict[str, Any] = {}
        for name, value in changes.items():
            if value is None:
                continue
            if name in _FLAGS:
                updates[name] = bool(value)
            else:
                updates[name] = _clamp_number(name, value)
        changed = replace(self, **updates)
        if changed.strict_proctoring:  # strict rules only work in fullscreen and without the clipboard
            changed = replace(changed, fullscreen_required=True, block_copy_paste=True)
        return changed

    def apply(self, changes: Mapping[str, Any], status: ExamStatus) -> ExamSettings:
        """Apply a mentor's edit, enforcing what may change in ``status``."""
        if status is ExamStatus.ENDED:
            raise ExamEndedError()
        requested = {name for name, value in changes.items() if value is not None}
        if status is ExamStatus.LIVE:
            frozen = sorted(requested - LIVE_EDITABLE)
            if frozen:
                raise ValidationFailed("The time limit and the proctoring switches cannot change once "
                                       "the exam has started", details={"fields": frozen})
        return self.changed(changes)


MAX_DURATION_MINUTES = _NUMBER_RANGES["duration_minutes"][1]


def extended(settings: ExamSettings, minutes: int) -> ExamSettings:
    """More time for a running exam (an administrator's action). Refused rather than cut short at the limit."""
    total = settings.duration_minutes + minutes
    if minutes < 1 or total > MAX_DURATION_MINUTES:
        left = MAX_DURATION_MINUTES - settings.duration_minutes
        raise ValidationFailed(f"An exam can last {MAX_DURATION_MINUTES} minutes at most; {left} more can be added",
                               details={"field": "minutes", "maximum": max(0, left)})
    return replace(settings, duration_minutes=total)


def _clamp_number(name: str, value: Any) -> int:
    low, high, default = _NUMBER_RANGES[name]
    if isinstance(value, bool):
        raise ValidationFailed(f"{name} must be a number")
    try:
        number = int(float(default if value == "" else value))
    except (TypeError, ValueError) as exc:
        raise ValidationFailed(f"{name} must be a number") from exc
    return max(low, min(number, high))
