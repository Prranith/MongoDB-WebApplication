"""The ``Mailer`` contract: branded layout plus a pluggable transport."""

from __future__ import annotations

from codeleaf.contracts.notification import DeliveryFailed, EmailMessage, InlineImage
from codeleaf.services.notification.application.layout import simple_page
from codeleaf.services.notification.application.ports import BrandAssets, MailTransport


class BrandedMailer:
    def __init__(self, transport: MailTransport, assets: BrandAssets) -> None:
        self._transport = transport
        self._assets = assets

    @property
    def transport(self) -> MailTransport:
        return self._transport

    def send(self, message: EmailMessage) -> None:
        recipients = tuple(r.strip() for r in message.to if r and r.strip())
        if not recipients:
            raise DeliveryFailed("The message has no recipient")
        try:
            self._transport.send(message)
        except DeliveryFailed:
            raise
        except Exception as exc:  # noqa: BLE001 - transports must only ever surface DeliveryFailed
            raise DeliveryFailed(f"{self._transport.name} transport error: {type(exc).__name__}") from exc

    def render_branded(self, *, title: str, body_html: str, body_text: str) -> tuple[str, str, tuple[InlineImage, ...]]:
        text = f"{body_text.rstrip()}\n\n— CodeLeaf"
        return simple_page(title=title, body_html=body_html), text, self._assets.inline_images()
