from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta

import pytest

from codeleaf.services.identity.infrastructure.password_hashing import WerkzeugCompatibleHasher
from codeleaf.services.identity.tests.support import AUTH_DB, PASSWORD, make_harness, sign_up

NEW_PASSWORD = "an even better passphrase"


def _login(h, password, email="ada@example.com"):
    return h.anonymous().post("/api/v1/auth/sessions", json={"email": email, "password": password})


def test_forgot_password_emails_relative_link_without_revealing_accounts() -> None:
    h, mailer = make_harness()
    sign_up(h, mailer)
    sent_before = len(mailer.sent)

    known = h.client.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    unknown = h.client.post("/api/v1/auth/password/forgot", json={"email": "ghost@example.com"})

    assert known.status_code == unknown.status_code == 204
    assert len(mailer.sent) == sent_before + 1
    assert "/reset-password?token=" in mailer.sent[-1].text
    assert "http" not in mailer.sent[-1].text.split("/reset-password")[0].splitlines()[-1]
    [record] = list(h.mongo.database(AUTH_DB)["password_resets"].find())
    assert mailer.last_reset_token() not in str(record)


def test_reset_link_uses_public_base_url_when_configured() -> None:
    h, mailer = make_harness(settings={"public_base_url": "https://codeleaf.example"})
    sign_up(h, mailer)
    h.client.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    assert "https://codeleaf.example/reset-password?token=" in mailer.sent[-1].text


def test_reset_changes_password_revokes_sessions_and_is_single_use() -> None:
    h, mailer = make_harness()
    signed_in = sign_up(h, mailer)
    h.client.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    token = mailer.last_reset_token()

    response = h.client.post("/api/v1/auth/password/reset", json={"token": token, "newPassword": NEW_PASSWORD})

    assert response.status_code == 204
    assert _login(h, PASSWORD).status_code == 401
    assert _login(h, NEW_PASSWORD).status_code == 201
    h.clock.advance(16)
    assert signed_in.get("/api/v1/users/me").status_code == 401
    again = h.client.post("/api/v1/auth/password/reset", json={"token": token, "newPassword": "something else!"})
    assert again.status_code == 422 and again.json()["error"]["code"] == "RESET_TOKEN_INVALID"


def test_reset_token_only_opens_its_own_account() -> None:
    """Regression: the old lookup took the first unexpired reset of *any* user."""
    h, mailer = make_harness()
    sign_up(h, mailer, email="ada@example.com")
    sign_up(h, mailer, email="bob@example.com", name="Bob Builder")
    h.client.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    h.client.post("/api/v1/auth/password/forgot", json={"email": "bob@example.com"})
    bob_token = mailer.last_reset_token()

    assert h.client.post("/api/v1/auth/password/reset",
                         json={"token": bob_token, "newPassword": NEW_PASSWORD}).status_code == 204

    assert _login(h, NEW_PASSWORD, email="bob@example.com").status_code == 201
    assert _login(h, PASSWORD, email="ada@example.com").status_code == 201
    forged = h.client.post("/api/v1/auth/password/reset", json={"token": "guess", "newPassword": NEW_PASSWORD})
    assert forged.status_code == 422


def test_expired_reset_token_is_rejected_and_weak_password_does_not_burn_token() -> None:
    h, mailer = make_harness()
    sign_up(h, mailer)
    h.client.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    token = mailer.last_reset_token()

    weak = h.client.post("/api/v1/auth/password/reset", json={"token": token, "newPassword": "short"})
    assert weak.status_code == 422 and weak.json()["error"]["code"] == "VALIDATION_FAILED"

    h.mongo.database(AUTH_DB)["password_resets"].update_many(
        {}, {"$set": {"expiresAt": datetime.now(UTC) - timedelta(seconds=1)}})
    expired = h.client.post("/api/v1/auth/password/reset", json={"token": token, "newPassword": NEW_PASSWORD})
    assert expired.status_code == 422


def test_reset_mail_failure_is_silent_and_discards_the_token() -> None:
    h, mailer = make_harness()
    sign_up(h, mailer)
    mailer.fail = True
    assert h.client.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"}).status_code == 204
    assert h.mongo.database(AUTH_DB)["password_resets"].count_documents({}) == 0


def test_change_password_requires_current_and_keeps_only_this_session() -> None:
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    other = h.anonymous()
    assert other.post("/api/v1/auth/sessions", json={"email": "ada@example.com", "password": PASSWORD}).status_code \
        == 201

    bad = client.put("/api/v1/auth/password", json={"currentPassword": "wrong one", "newPassword": NEW_PASSWORD})
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "INCORRECT_PASSWORD"

    ok = client.put("/api/v1/auth/password", json={"currentPassword": PASSWORD, "newPassword": NEW_PASSWORD})
    assert ok.status_code == 204
    h.clock.advance(16)
    assert client.get("/api/v1/users/me").status_code == 200
    assert other.get("/api/v1/users/me").status_code == 401
    assert _login(h, NEW_PASSWORD).status_code == 201


def test_change_password_requires_sign_in() -> None:
    h, _ = make_harness()
    response = h.client.put("/api/v1/auth/password", json={"currentPassword": "x", "newPassword": NEW_PASSWORD})
    assert response.status_code == 401


# Hashing compatibility ------------------------------------------------------

def test_hasher_round_trip_and_rejects_garbage() -> None:
    hasher = WerkzeugCompatibleHasher()
    stored = hasher.hash(PASSWORD)
    assert stored.startswith("scrypt:32768:8:1$")
    assert hasher.verify(stored, PASSWORD)
    assert not hasher.verify(stored, PASSWORD + "!")
    assert not hasher.verify("", PASSWORD)
    assert not hasher.verify("md5$abc$def", PASSWORD)
    assert not hasher.needs_rehash(stored)
    assert hasher.needs_rehash("pbkdf2:sha256:1000$a$b")


def test_hasher_verifies_werkzeug_hashes_and_werkzeug_verifies_ours() -> None:
    security = pytest.importorskip("werkzeug.security")
    hasher = WerkzeugCompatibleHasher()

    assert hasher.verify(security.generate_password_hash(PASSWORD, method="scrypt"), PASSWORD)
    assert hasher.verify(security.generate_password_hash(PASSWORD, method="pbkdf2:sha256:1000"), PASSWORD)
    assert security.check_password_hash(hasher.hash(PASSWORD), PASSWORD)


def _pbkdf2(digest: str, iterations: int, salt: str = "saltsalt") -> str:
    derived = hashlib.pbkdf2_hmac(digest, PASSWORD.encode(), salt.encode(), iterations).hex()
    return f"pbkdf2:{digest}:{iterations}${salt}${derived}"


def test_hasher_still_verifies_legacy_pbkdf2_hashes() -> None:
    assert WerkzeugCompatibleHasher().verify(_pbkdf2("sha256", 600_000), PASSWORD)


@pytest.mark.parametrize("stored", [
    "scrypt:4294967296:8:1$salt$abcd",          # N far beyond the bound: no huge work requested
    "scrypt:16384:8:1:9$salt$abcd",             # too many parameters
    "scrypt:16384:0:1$salt$abcd",               # r must be positive
    "pbkdf2:md5:1000$salt$abcd",                # digest outside the allow-list
    "pbkdf2:sha256:99999999999$salt$abcd",      # iterations beyond the bound
    "pbkdf2:sha256:1000$$abcd",                 # empty salt
    "pbkdf2:sha256:1000$salt$",                 # empty expected value
])
def test_hasher_rejects_out_of_bounds_stored_hashes(stored: str) -> None:
    assert not WerkzeugCompatibleHasher().verify(stored, PASSWORD)


def test_hasher_rejects_unknown_digest_even_with_a_matching_value() -> None:
    forged = _pbkdf2("sha256", 1000).replace("pbkdf2:sha256:", "pbkdf2:sha3_256:")
    assert not WerkzeugCompatibleHasher().verify(forged, PASSWORD)
