"""Turns the contract's EmailMessage into a MIME message (text, HTML with inline
``cid:`` images, attachments)."""

from __future__ import annotations

from email.message import EmailMessage as MimeMessage
from email.utils import formataddr

from codeleaf.contracts.notification import EmailMessage


def compose_mime(message: EmailMessage, *, sender: str, from_name: str) -> MimeMessage:
    mime = MimeMessage()
    mime["Subject"] = message.subject
    mime["From"] = formataddr((from_name, sender)) if from_name else sender
    mime["To"] = ", ".join(message.to)
    if message.reply_to:
        mime["Reply-To"] = message.reply_to
    mime.set_content(message.text or "")
    if message.html:
        mime.add_alternative(message.html, subtype="html")
        html_part = mime.get_payload()[-1]
        for image in message.inline_images:
            maintype, _, subtype = image.mime_type.partition("/")
            html_part.add_related(image.content, maintype=maintype, subtype=subtype or "png",
                                  cid=f"<{image.content_id}>", filename=f"{image.content_id}.{subtype or 'png'}")
    for attachment in message.attachments:
        maintype, _, subtype = attachment.mime_type.partition("/")
        mime.add_attachment(attachment.content, maintype=maintype or "application",
                            subtype=subtype or "octet-stream", filename=attachment.filename)
    return mime
