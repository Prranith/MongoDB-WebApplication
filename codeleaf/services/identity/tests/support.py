"""Shared helpers for identity tests."""

from __future__ import annotations

import re

from fastapi.testclient import TestClient

from codeleaf.app.testing import Harness
from codeleaf.contracts.notification import DeliveryFailed, EmailMessage, Mailer

PASSWORD = "correct horse battery"
AUTH_DB = "codeleaf_auth"


class FakeMailer:
    def __init__(self) -> None:
        self.sent: list[EmailMessage] = []
        self.fail = False

    def send(self, message: EmailMessage) -> None:
        if self.fail:
            raise DeliveryFailed("smtp down")
        self.sent.append(message)

    def render_branded(self, *, title: str, body_html: str, body_text: str):
        return f"<h1>{title}</h1>{body_html}", body_text, ()

    def last_code(self) -> str:
        return re.search(r"\b(\d{6})\b", self.sent[-1].text).group(1)

    def last_reset_token(self) -> str:
        return re.search(r"reset-password\?token=([A-Za-z0-9_\-%]+)", self.sent[-1].text).group(1)


def make_harness(**kwargs) -> tuple[Harness, FakeMailer]:
    mailer = FakeMailer()
    return Harness(services=["identity"], fakes={Mailer: mailer}, **kwargs), mailer


def sign_up(h: Harness, mailer: FakeMailer, email: str = "ada@example.com", name: str = "Ada Lovelace",
            password: str = PASSWORD, client: TestClient | None = None) -> TestClient:
    """Create a verified account; returns a client signed in as it."""
    client = client or h.anonymous()
    started = client.post("/api/v1/auth/signup", json={"name": name, "email": email, "password": password,
                                                        "college": "Analytical Engine Institute"})
    assert started.status_code == 201, started.text
    verified = client.post("/api/v1/auth/signup/verify", json={"email": email, "code": mailer.last_code()})
    assert verified.status_code == 201, verified.text
    return client


def users_collection(h: Harness):
    return h.mongo.database(AUTH_DB)["users"]
