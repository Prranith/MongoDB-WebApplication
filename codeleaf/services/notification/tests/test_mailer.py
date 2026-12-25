from __future__ import annotations

import email
import json
import smtplib
from email import policy

import httpx
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.config import ConfigError, Env
from codeleaf.app.testing import Harness
from codeleaf.contracts.notification import Attachment, DeliveryFailed, EmailMessage, InlineImage, Mailer
from codeleaf.services.notification.config import NotificationConfig
from codeleaf.services.notification.infrastructure.mime import compose_mime
from codeleaf.services.notification.infrastructure.transports.factory import TransportContext, TransportFactory
from codeleaf.services.notification.infrastructure.transports.gmail_api import GmailApiTransport
from codeleaf.services.notification.infrastructure.transports.smtp import SmtpTransport

MESSAGE = EmailMessage(to=("ada@example.com",), subject="Hello", text="Plain body", html="<p>Hi</p>",
                       attachments=(Attachment("a.csv", b"x,y", "text/csv"),),
                       inline_images=(InlineImage("codeleaf-logo", b"\x89PNG"),))


def _choose(env: dict, production: bool = False) -> str:
    config = NotificationConfig.from_env(Env(env))
    return TransportFactory().choose(TransportContext(config=config, clock=FrozenClock(), production=production))


def test_factory_selects_transport_from_configuration() -> None:
    smtp = {"SMTP_PASSWORD": "'app-pass'", "GMAIL_SENDER_EMAIL": "bot@example.com"}
    gmail = {"GOOGLE_CLIENT_ID": "id", "GOOGLE_CLIENT_SECRET": "s", "GOOGLE_REFRESH_TOKEN": "r",
             "GMAIL_SENDER_EMAIL": "bot@example.com"}
    assert _choose({}) == "console"
    assert _choose({}, production=True) == "unconfigured"
    assert _choose(smtp, production=True) == "smtp"
    assert _choose({**smtp, "AUTH_EMAIL_DEV_MODE": "1"}, production=True) == "console"
    assert _choose(gmail, production=True) == "gmail_api"
    assert _choose({**smtp, "MAIL_TRANSPORT": "console"}) == "console"
    assert NotificationConfig.from_env(Env(smtp)).smtp_password == "app-pass"  # pasted quotes removed
    with pytest.raises(ConfigError):
        _choose({"MAIL_TRANSPORT": "carrier-pigeon"})


def test_unconfigured_production_mailer_raises_delivery_failed() -> None:
    harness = Harness(services=["notification"], settings={"environment": "production"})
    with pytest.raises(DeliveryFailed):
        harness.container.resolve(Mailer).send(MESSAGE)


def test_render_branded_wraps_content_with_logo_images() -> None:
    harness = Harness(services=["notification"])
    html, text, images = harness.container.resolve(Mailer).render_branded(
        title="Verify your email", body_html="<p>Code <b>123456</b></p>", body_text="Code 123456")
    assert "Verify your email" in html and "<b>123456</b>" in html and "cid:codeleaf-wordmark" in html
    assert text.startswith("Code 123456")
    assert {i.content_id for i in images} == {"codeleaf-logo", "codeleaf-wordmark"}
    assert all(i.content.startswith(b"\x89PNG") for i in images)


def test_mime_message_carries_html_inline_images_and_attachments() -> None:
    mime = compose_mime(MESSAGE, sender="bot@example.com", from_name="CodeLeaf")
    parsed = email.message_from_bytes(mime.as_bytes(), policy=policy.default)
    assert parsed["From"] == "CodeLeaf <bot@example.com>"
    parts = {part.get_content_type(): part for part in parsed.walk()}
    assert {"text/plain", "text/html", "image/png", "text/csv"} <= set(parts)
    assert parts["image/png"]["Content-ID"] == "<codeleaf-logo>"


class _FakeSmtp:
    instances: list[_FakeSmtp] = []

    def __init__(self, fail: Exception | None = None) -> None:
        self.calls: list[str] = []
        self.fail = fail

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def ehlo(self):
        self.calls.append("ehlo")

    def starttls(self):
        self.calls.append("starttls")

    def login(self, user, password):
        self.calls.append(f"login:{user}")
        if self.fail:
            raise self.fail

    def send_message(self, message):
        self.calls.append(f"send:{message['To']}")


def test_smtp_transport_uses_starttls_and_maps_errors() -> None:
    connections: list[tuple] = []
    fake = _FakeSmtp()

    def connect(host, port, timeout, implicit_tls):
        connections.append((host, port, implicit_tls))
        return fake

    transport = SmtpTransport(host="smtp.example", port=587, sender="bot@example.com", password="pw",
                              from_name="CodeLeaf", connect=connect)
    transport.send(MESSAGE)
    assert connections == [("smtp.example", 587, False)]
    assert fake.calls == ["ehlo", "starttls", "ehlo", "login:bot@example.com", "send:ada@example.com"]

    failing = SmtpTransport(host="h", port=465, sender="bot@example.com", password="pw", from_name="",
                            connect=lambda *a: _FakeSmtp(smtplib.SMTPAuthenticationError(535, b"no")))
    with pytest.raises(DeliveryFailed, match="login was rejected"):
        failing.send(MESSAGE)


def test_gmail_api_transport_refreshes_token_once_and_sends_raw_message() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.host == "oauth2.googleapis.com":
            return httpx.Response(200, json={"access_token": "tok", "expires_in": 3600})
        assert request.headers["Authorization"] == "Bearer tok"
        assert json.loads(request.content)["raw"]
        return httpx.Response(200, json={"id": "m1"})

    transport = GmailApiTransport(client_id="id", client_secret="s", refresh_token="r", sender="bot@example.com",
                                  from_name="CodeLeaf", clock=FrozenClock(),
                                  client=httpx.Client(transport=httpx.MockTransport(handler)))
    transport.send(MESSAGE)
    transport.send(MESSAGE)
    assert calls == ["/token", "/gmail/v1/users/me/messages/send", "/gmail/v1/users/me/messages/send"]


def test_gmail_api_transport_explains_revoked_authorization() -> None:
    transport = GmailApiTransport(
        client_id="id", client_secret="s", refresh_token="r", sender="bot@example.com", from_name="",
        clock=FrozenClock(),
        client=httpx.Client(transport=httpx.MockTransport(
            lambda request: httpx.Response(400, json={"error": "invalid_grant"}))))
    with pytest.raises(DeliveryFailed, match="expired or was revoked"):
        transport.send(MESSAGE)
