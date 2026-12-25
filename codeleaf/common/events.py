"""In-process publish/subscribe for domain events (Observer pattern).

Services announce facts ("an exam ended") without knowing who listens, and
react to other services' facts without being called by them. That keeps the
dependency arrows pointing at ``codeleaf.contracts.events`` instead of at
each other.

Delivery is synchronous and best-effort: a failing subscriber is logged and
does not affect the publisher or other subscribers. The :class:`EventBus`
protocol allows a durable implementation (for example a Mongo outbox) to be
substituted without touching publishers or subscribers.
"""

from __future__ import annotations

import threading
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Protocol, TypeVar

from codeleaf.common.logging import get_logger

log = get_logger(__name__)


@dataclass(frozen=True, kw_only=True)
class DomainEvent:
    occurred_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))

    @property
    def event_type(self) -> str:
        """The event's type name (not ``name``, so events may have a ``name`` field)."""
        return type(self).__name__


E = TypeVar("E", bound=DomainEvent)
Handler = Callable[[E], None]


class EventBus(Protocol):
    def publish(self, event: DomainEvent) -> None: ...

    def subscribe(self, event_type: type[E], handler: Callable[[E], None]) -> None: ...


class InProcessEventBus:
    def __init__(self) -> None:
        self._handlers: dict[type, list[Callable]] = defaultdict(list)
        self._lock = threading.Lock()

    def subscribe(self, event_type: type[E], handler: Callable[[E], None]) -> None:
        with self._lock:
            self._handlers[event_type].append(handler)

    def publish(self, event: DomainEvent) -> None:
        with self._lock:
            handlers = [h for cls in type(event).__mro__ for h in self._handlers.get(cls, ())]
        for handler in handlers:
            try:
                handler(event)
            except Exception:  # noqa: BLE001 - isolate subscribers from each other
                log.exception("event_handler_failed", event=event.event_type, handler=getattr(handler, "__qualname__", "?"))


class RecordingEventBus(InProcessEventBus):
    """Event bus that also keeps every published event. For tests."""

    def __init__(self) -> None:
        super().__init__()
        self.published: list[DomainEvent] = []

    def publish(self, event: DomainEvent) -> None:
        self.published.append(event)
        super().publish(event)

    def of_type(self, event_type: type[E]) -> list[E]:
        return [e for e in self.published if isinstance(e, event_type)]
