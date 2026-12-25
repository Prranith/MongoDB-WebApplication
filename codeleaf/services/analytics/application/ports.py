"""What the analytics use cases need from storage and from a background executor."""

from __future__ import annotations

from collections.abc import Callable
from typing import Protocol

from codeleaf.services.analytics.domain.model import AnalyticsSnapshot, ClientId, Counter


class AnalyticsStore(Protocol):
    def record_visit(self, client: ClientId, at: float) -> None:
        """Count a launch, remember the visitor, and mark them active at ``at``."""

    def mark_active(self, client: ClientId, at: float) -> None: ...

    def increment(self, counter: Counter, by: int = 1) -> None: ...

    def increment_collection(self, collection: str) -> None: ...

    def snapshot(self, *, active_since: float) -> AnalyticsSnapshot: ...


class BackgroundExecutor(Protocol):
    """Runs a small fire-and-forget piece of work, possibly off the request thread."""

    def __call__(self, work: Callable[[], None]) -> None: ...
