"""Transports that do not leave the process: console (development) and
unconfigured (production without credentials: every send fails clearly)."""

from __future__ import annotations

import threading
from collections import deque

from codeleaf.common.logging import get_logger
from codeleaf.contracts.notification import DeliveryFailed, EmailMessage

log = get_logger(__name__)


class ConsoleTransport:
    """Logs each message and keeps the most recent ones in memory (a dev outbox)."""

    name = "console"

    def __init__(self, *, keep: int = 50) -> None:
        self._outbox: deque[EmailMessage] = deque(maxlen=keep)
        self._lock = threading.Lock()

    @property
    def outbox(self) -> list[EmailMessage]:
        with self._lock:
            return list(self._outbox)

    def send(self, message: EmailMessage) -> None:
        with self._lock:
            self._outbox.append(message)
        log.info("email_console_delivery", to=list(message.to), subject=message.subject,
                 attachments=[a.filename for a in message.attachments], text=message.text[:2000])


class UnconfiguredTransport:
    name = "unconfigured"

    def send(self, message: EmailMessage) -> None:
        raise DeliveryFailed("Email delivery is not configured")
