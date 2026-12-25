"""Sends an email and records the outcome in the notification log.

Two policies:

* :meth:`TrackedDelivery.send_once` (event-driven sends): at most once per
  (room, kind). The log entry is claimed before sending and released on
  failure so a later trigger can retry. Nothing is ever raised.
* :meth:`TrackedDelivery.send_forced` (requested sends): goes out even if the
  email was sent before; a delivery failure raises :class:`UpstreamFailed`.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from codeleaf.common.clock import Clock
from codeleaf.common.errors import UpstreamFailed
from codeleaf.common.logging import get_logger
from codeleaf.contracts import room_ids
from codeleaf.contracts.notification import DeliveryFailed, EmailMessage, Mailer
from codeleaf.services.notification.application.errors import NotificationSkipped
from codeleaf.services.notification.application.ports import NotificationLog
from codeleaf.services.notification.domain.model import DeliveryRecord, DeliveryState, NotificationKind, mask_email

log = get_logger(__name__)

STALE_CLAIM_SECONDS = 300

MessageFactory = Callable[[], EmailMessage]


@dataclass(frozen=True)
class SendReport:
    kind: NotificationKind
    record: DeliveryRecord
    to: str


class TrackedDelivery:
    def __init__(self, *, mailer: Mailer, log_store: NotificationLog, clock: Clock) -> None:
        self._mailer = mailer
        self._log = log_store
        self._clock = clock

    def statuses(self, room_id: str) -> dict[NotificationKind, DeliveryRecord | None]:
        records = self._log.statuses(room_id)
        return {kind: records.get(kind) for kind in NotificationKind}

    def send_once(self, room_id: str, kind: NotificationKind, event_key: str, build: MessageFactory) -> None:
        room_id = room_ids.normalize(room_id)
        try:
            if not self._log.claim(room_id, kind, event_key, self._clock.now(), STALE_CLAIM_SECONDS):
                return
            try:
                self._mailer.send(build())
            except Exception as exc:  # noqa: BLE001 - recorded and released, never raised
                log.warning("exam_email_failed", room_id=room_id, kind=kind.value, error=error_text(exc))
                self._log.mark_failed(room_id, kind, event_key, error_text(exc), self._clock.now())
                return
            self._log.mark_sent(room_id, kind, event_key, self._clock.now())
        except Exception:  # noqa: BLE001 - the log itself failed; never break the publisher
            log.exception("exam_email_bookkeeping_failed", room_id=room_id, kind=kind.value)

    def send_forced(self, room_id: str, kind: NotificationKind, event_key: str, build: MessageFactory) -> SendReport:
        """Send regardless of earlier sends; record the outcome. Raises UpstreamFailed on delivery failure."""
        try:
            message = build()
        except NotificationSkipped as exc:
            self._log.mark_failed(room_id, kind, event_key, error_text(exc), self._clock.now())
            raise
        now = self._clock.now()
        try:
            self._mailer.send(message)
        except DeliveryFailed as exc:
            self._log.mark_failed(room_id, kind, event_key, error_text(exc), now)
            raise UpstreamFailed("The email could not be sent. Please try again in a few minutes.") from exc
        self._log.mark_sent(room_id, kind, event_key, now)
        record = DeliveryRecord(kind=kind, state=DeliveryState.SENT, sent_at=now, updated_at=now)
        return SendReport(kind=kind, record=record, to=mask_email(message.to[0]))


def error_text(exc: Exception) -> str:
    """A short, secret-free description for the status endpoint and logs."""
    if isinstance(exc, DeliveryFailed | NotificationSkipped):
        return str(exc)[:200] or type(exc).__name__
    return type(exc).__name__
