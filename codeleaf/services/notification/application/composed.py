"""The output every email composer produces (a shared value type, independent of any one composer)."""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.contracts.notification import Attachment


@dataclass(frozen=True)
class ComposedEmail:
    subject: str
    html: str
    text: str
    attachments: tuple[Attachment, ...] = ()
