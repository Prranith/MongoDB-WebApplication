"""Identity with the real notification service providing Mailer (console transport)."""

from __future__ import annotations

import re

from codeleaf.app.testing import Harness
from codeleaf.contracts.notification import Mailer
from codeleaf.services.identity.tests.support import PASSWORD


def test_signup_code_is_delivered_through_the_real_mailer() -> None:
    h = Harness(services=["identity", "notification"])
    outbox = h.container.resolve(Mailer).transport.outbox  # console transport keeps a dev outbox

    h.client.post("/api/v1/auth/signup", json={"name": "Ada Lovelace", "email": "ada@example.com",
                                               "password": PASSWORD, "college": "Somewhere"})
    [message] = h.container.resolve(Mailer).transport.outbox
    assert outbox == []  # snapshot taken before sending
    assert message.html == "" and message.text.startswith("Hi Ada Lovelace,\n\nYour CodeLeaf verification code is ")
    code = re.search(r"\b(\d{6})\b", message.text).group(1)

    response = h.client.post("/api/v1/auth/signup/verify", json={"email": "ada@example.com", "code": code})
    assert response.status_code == 201
