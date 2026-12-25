"""The emails identity sends: verification codes and password-reset links.

Content lives here; layout and delivery belong to the ``Mailer`` contract.
"""

from __future__ import annotations

import html
from urllib.parse import quote

from codeleaf.contracts.notification import EmailMessage, Mailer


class AccountEmails:
    def __init__(self, mailer: Mailer, *, public_base_url: str) -> None:
        self._mailer = mailer
        self._base_url = public_base_url.rstrip("/")

    def reset_link(self, token: str) -> str:
        """Absolute when the public URL is configured, otherwise site-relative."""
        return f"{self._base_url}/reset-password?token={quote(token, safe='')}"

    def send_verification_code(self, email: str, name: str, code: str, *, ttl_minutes: int) -> None:
        """Raises ``DeliveryFailed`` if the transport refuses the message."""
        first = html.escape(_first_name(name))
        body_html = (
            f"<p>Hi {first},</p>"
            "<p>Use this code to verify your email address and finish creating your CodeLeaf account:</p>"
            f'<p style="font:700 28px/1.2 Consolas,Menlo,monospace;letter-spacing:6px">{html.escape(code)}</p>'
            f"<p>The code expires in {ttl_minutes} minutes. If you did not sign up, ignore this email.</p>"
        )
        body_text = (f"Hi {_first_name(name)},\n\nYour CodeLeaf verification code is {code}.\n"
                     f"It expires in {ttl_minutes} minutes.\n\nIf you did not sign up, ignore this email.")
        self._send(email, "Verify your CodeLeaf email", "Verify your email", body_html, body_text)

    def send_password_reset(self, email: str, name: str, link: str, *, ttl_minutes: int) -> None:
        first = html.escape(_first_name(name))
        safe_link = html.escape(link, quote=True)
        body_html = (
            f"<p>Hi {first},</p>"
            "<p>We received a request to reset your CodeLeaf password.</p>"
            f'<p><a href="{safe_link}" style="display:inline-block;padding:11px 20px;background:#15803d;'
            f'color:#ffffff;border-radius:6px;font-weight:700;text-decoration:none">Choose a new password</a></p>'
            f"<p>The link works once and expires in {ttl_minutes} minutes. "
            "If you did not ask for this, you can ignore this email; your password stays the same.</p>"
        )
        body_text = (f"Hi {_first_name(name)},\n\nWe received a request to reset your CodeLeaf password.\n"
                     f"Open this link within {ttl_minutes} minutes to choose a new one:\n{link}\n\n"
                     "If you did not ask for this, ignore this email.")
        self._send(email, "Reset your CodeLeaf password", "Reset your password", body_html, body_text)

    def _send(self, to: str, subject: str, title: str, body_html: str, body_text: str) -> None:
        rendered_html, rendered_text, images = self._mailer.render_branded(
            title=title, body_html=body_html, body_text=body_text)
        self._mailer.send(EmailMessage(to=(to,), subject=subject, text=rendered_text, html=rendered_html,
                                       inline_images=images))


def _first_name(name: str) -> str:
    return (name or "there").strip().split(" ")[0] or "there"
