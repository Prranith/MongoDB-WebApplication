"""What the notification use cases need from the outside world."""

from __future__ import annotations

from datetime import datetime
from typing import Protocol

from codeleaf.contracts.notification import EmailMessage, InlineImage
from codeleaf.services.notification.domain.model import DeliveryRecord, NotificationKind


class MailTransport(Protocol):
    """A way of handing a message to the outside world (Strategy)."""

    name: str

    def send(self, message: EmailMessage) -> None:
        """Deliver or raise ``DeliveryFailed``."""


class BrandAssets(Protocol):
    def inline_images(self) -> tuple[InlineImage, ...]:
        """Logo images referenced as ``cid:codeleaf-logo`` and ``cid:codeleaf-wordmark``."""


class NotificationLog(Protocol):
    """At-most-once bookkeeping per (room, kind)."""

    def claim(self, room_id: str, kind: NotificationKind, event_key: str, now: datetime,
              stale_after_seconds: float) -> bool:
        """True if this caller may send now. A failed or stale claim, or a sent
        record for a different ``event_key`` (e.g. a new schedule), can be re-claimed."""

    def mark_sent(self, room_id: str, kind: NotificationKind, event_key: str, now: datetime) -> None: ...

    def mark_failed(self, room_id: str, kind: NotificationKind, event_key: str, error: str, now: datetime) -> None:
        """Record the failure and release the claim so a later trigger can retry."""

    def statuses(self, room_id: str) -> dict[NotificationKind, DeliveryRecord]: ...
