"""Chooses and builds the mail transport from configuration (Factory + Strategy).

An explicit ``MAIL_TRANSPORT`` wins. Otherwise the first matching rule picks:
dev mode -> console, SMTP credentials -> smtp, Gmail OAuth credentials ->
gmail_api, nothing outside production -> console, nothing in production ->
unconfigured (sends fail with ``DeliveryFailed``). A new transport is one
more builder and, if needed, one more rule.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from codeleaf.common.clock import Clock
from codeleaf.common.config import ConfigError
from codeleaf.common.logging import get_logger
from codeleaf.services.notification.application.ports import MailTransport
from codeleaf.services.notification.config import NotificationConfig
from codeleaf.services.notification.infrastructure.transports.console import ConsoleTransport, UnconfiguredTransport

log = get_logger(__name__)


@dataclass(frozen=True)
class TransportContext:
    config: NotificationConfig
    clock: Clock
    production: bool


Builder = Callable[[TransportContext], MailTransport]
Rule = tuple[Callable[[TransportContext], bool], str]


def _smtp(ctx: TransportContext) -> MailTransport:
    from codeleaf.services.notification.infrastructure.transports.smtp import SmtpTransport

    c = ctx.config
    return SmtpTransport(host=c.smtp_host, port=c.smtp_port, sender=c.sender_email, password=c.smtp_password,
                         from_name=c.from_name, timeout=c.timeout_seconds)


def _gmail_api(ctx: TransportContext) -> MailTransport:
    from codeleaf.services.notification.infrastructure.transports.gmail_api import GmailApiTransport

    c = ctx.config
    return GmailApiTransport(client_id=c.google_client_id, client_secret=c.google_client_secret,
                             refresh_token=c.google_refresh_token, sender=c.sender_email, from_name=c.from_name,
                             clock=ctx.clock, timeout=c.timeout_seconds)


DEFAULT_BUILDERS: dict[str, Builder] = {
    "smtp": _smtp,
    "gmail_api": _gmail_api,
    "console": lambda ctx: ConsoleTransport(),
    "unconfigured": lambda ctx: UnconfiguredTransport(),
}

DEFAULT_RULES: tuple[Rule, ...] = (
    (lambda ctx: ctx.config.dev_mode, "console"),
    (lambda ctx: ctx.config.smtp_configured, "smtp"),
    (lambda ctx: ctx.config.gmail_api_configured, "gmail_api"),
    (lambda ctx: not ctx.production, "console"),
)


class TransportFactory:
    def __init__(self, builders: dict[str, Builder] | None = None, rules: tuple[Rule, ...] = DEFAULT_RULES) -> None:
        self._builders = dict(builders or DEFAULT_BUILDERS)
        self._rules = rules

    def choose(self, ctx: TransportContext) -> str:
        explicit = ctx.config.transport
        if explicit:
            if explicit not in self._builders:
                raise ConfigError(f"MAIL_TRANSPORT must be one of {sorted(self._builders)}, got {explicit!r}")
            return explicit
        return next((name for matches, name in self._rules if matches(ctx)), "unconfigured")

    def build(self, ctx: TransportContext) -> MailTransport:
        name = self.choose(ctx)
        if name == "unconfigured":
            log.warning("mail_transport_unconfigured",
                        hint="set SMTP_PASSWORD + GMAIL_SENDER_EMAIL, or Gmail OAuth credentials")
        return self._builders[name](ctx)
