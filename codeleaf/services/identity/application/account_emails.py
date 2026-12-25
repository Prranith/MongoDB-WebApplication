"""The emails identity sends: verification codes and password-reset links.

Content lives here; layout and delivery belong to the ``Mailer`` contract.
"""

from __future__ import annotations

from urllib.parse import quote

from codeleaf.contracts.notification import EmailMessage, Mailer


class AccountEmails:
    def __init__(self, mailer: Mailer, *, public_base_url: str) -> None:
        self._mailer = mailer
        self._base_url = public_base_url.rstrip("/")

    def reset_link(self, token: str) -> str:
        """The page the web app opens its reset form on: ``/?reset=<token>``.

        Absolute when the public URL is configured, otherwise site-relative.
        """
        return f"{self._base_url}/?reset={quote(token, safe='')}"

    def send_verification_code(self, email: str, name: str, code: str, *, ttl_minutes: int) -> None:
        """Raises ``DeliveryFailed`` if the transport refuses the message."""
        body_text = (f"Hi {name},\n\nYour CodeLeaf verification code is {code}.\n"
                     f"This code expires in {ttl_minutes} minutes.\n\nCodeLeaf Security")
        self._send(email, "Verify your CodeLeaf email", body_text)

    def send_password_reset(self, email: str, name: str, link: str, *, ttl_minutes: int) -> None:
        body_text = (f"Hi {name},\n\nWe received a request to reset your CodeLeaf password.\n"
                     f"Open this link within {ttl_minutes} minutes to choose a new password:\n{link}\n\n"
                     "If you did not request this, you can safely ignore this email.\n\nCodeLeaf Security")
        self._send(email, "Reset your CodeLeaf password", body_text)

    def _send(self, to: str, subject: str, body_text: str) -> None:
        """Account emails are plain text, as the CodeLeaf app has always sent them."""
        self._mailer.send(EmailMessage(to=(to,), subject=subject, text=body_text))


