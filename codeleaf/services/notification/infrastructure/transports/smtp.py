"""SMTP delivery (e.g. Gmail with an app password): STARTTLS, or implicit TLS on 465."""

from __future__ import annotations

import smtplib
from collections.abc import Callable

from codeleaf.contracts.notification import DeliveryFailed, EmailMessage
from codeleaf.services.notification.infrastructure.mime import compose_mime

Connector = Callable[[str, int, float, bool], smtplib.SMTP]


def _connect(host: str, port: int, timeout: float, implicit_tls: bool) -> smtplib.SMTP:
    return smtplib.SMTP_SSL(host, port, timeout=timeout) if implicit_tls else smtplib.SMTP(host, port, timeout=timeout)


class SmtpTransport:
    name = "smtp"

    def __init__(self, *, host: str, port: int, sender: str, password: str, from_name: str,
                 timeout: float = 15.0, connect: Connector = _connect) -> None:
        self._host = host
        self._port = port
        self._sender = sender
        self._password = password
        self._from_name = from_name
        self._timeout = timeout
        self._connect = connect

    def send(self, message: EmailMessage) -> None:
        mime = compose_mime(message, sender=self._sender, from_name=self._from_name)
        implicit_tls = self._port == 465
        try:
            with self._connect(self._host, self._port, self._timeout, implicit_tls) as smtp:
                if not implicit_tls:
                    smtp.ehlo()
                    smtp.starttls()
                    smtp.ehlo()
                smtp.login(self._sender, self._password)
                smtp.send_message(mime)
        except smtplib.SMTPAuthenticationError as exc:
            raise DeliveryFailed("SMTP login was rejected; check the sender address and app password") from exc
        except (OSError, smtplib.SMTPException) as exc:
            raise DeliveryFailed(f"SMTP delivery failed ({type(exc).__name__})") from exc
