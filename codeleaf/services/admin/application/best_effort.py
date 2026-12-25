"""Best-effort reads for console sections that must not break the page.

Telemetry and optional panels are best-effort: one failing source degrades its
own section to a default value instead of failing the whole response. This
module is the single place that rule lives (a small Template/Decorator-style
guard around a call), so every such failure is handled and logged the same way.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import TypeVar

from codeleaf.common.logging import get_logger

log = get_logger(__name__)

R = TypeVar("R")


def best_effort(call: Callable[[], R], default: R, *, section: str) -> R:
    """``call()``, or ``default`` (logging ``admin_section_failed``) when it raises."""
    try:
        return call()
    except Exception:  # noqa: BLE001 - one failing section must not break the page
        log.warning("admin_section_failed", section=section, exc_info=True)
        return default
