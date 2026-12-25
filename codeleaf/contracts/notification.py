"""Outbound email. Provided by ``services.notification``.

Services that need to email someone (identity's verification codes) build an
:class:`EmailMessage` and hand it to :class:`Mailer`; the transport (SMTP,
Gmail API, console) is the notification service's concern.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


class DeliveryFailed(Exception):
    """The message could not be handed to the mail transport."""


@dataclass(frozen=True)
class Attachment:
    filename: str
    content: bytes
    mime_type: str


@dataclass(frozen=True)
class InlineImage:
    content_id: str
    content: bytes
    mime_type: str = "image/png"


@dataclass(frozen=True)
class EmailMessage:
    to: tuple[str, ...]
    subject: str
    text: str
    html: str = ""
    attachments: tuple[Attachment, ...] = ()
    inline_images: tuple[InlineImage, ...] = ()
    reply_to: str = ""


class Mailer(Protocol):
    def send(self, message: EmailMessage) -> None:
        """Deliver or raise :class:`DeliveryFailed`."""

    def render_branded(self, *, title: str, body_html: str, body_text: str) -> tuple[str, str, tuple[InlineImage, ...]]:
        """Wrap content in the CodeLeaf email layout: returns (html, text, inline images)."""
