from __future__ import annotations

from datetime import timedelta

from codeleaf.contracts.events import UserRegistered
from codeleaf.services.identity.tests.support import AUTH_DB, PASSWORD, make_harness, sign_up, users_collection

SIGNUP = {"name": "Ada Lovelace", "email": "Ada@Example.com", "password": PASSWORD, "college": "Somewhere College"}


def test_signup_emails_a_code_and_stores_only_a_pending_record() -> None:
    h, mailer = make_harness()

    response = h.client.post("/api/v1/auth/signup", json=SIGNUP)

    assert response.status_code == 201
    assert response.json() == {"verificationRequired": True, "email": "ada@example.com"}
    assert mailer.sent[-1].to == ("ada@example.com",)
    assert users_collection(h).count_documents({}) == 0
    pending = h.mongo.database(AUTH_DB)["pending_signups"].find_one({"email": "ada@example.com"})
    assert pending["attempts"] == 0
    assert mailer.last_code() not in str(pending)  # only the HMAC is stored
    assert pending["passwordHash"].startswith("scrypt:32768:8:1$")


def test_verify_creates_account_session_and_event() -> None:
    h, mailer = make_harness()
    h.client.post("/api/v1/auth/signup", json=SIGNUP)

    response = h.client.post("/api/v1/auth/signup/verify", json={"email": "ada@example.com",
                                                                 "code": mailer.last_code()})

    assert response.status_code == 201
    body = response.json()
    assert body["authenticated"] is True
    assert body["user"]["email"] == "ada@example.com" and body["user"]["emailVerified"] is True
    cookie = response.headers["set-cookie"]
    assert "codeleaf_session=" in cookie and "HttpOnly" in cookie and "SameSite=lax" in cookie and "Path=/" in cookie
    doc = users_collection(h).find_one({"email": "ada@example.com"})
    assert doc["providers"] == ["password"] and doc["status"] == "active"
    assert h.mongo.database(AUTH_DB)["pending_signups"].count_documents({}) == 0
    assert h.client.get("/api/v1/auth/session").json()["authenticated"] is True
    [event] = h.events.of_type(UserRegistered)
    assert event.user_id == body["user"]["id"] and event.email == "ada@example.com"


def test_wrong_code_counts_attempts_then_locks() -> None:
    h, mailer = make_harness()
    h.client.post("/api/v1/auth/signup", json=SIGNUP)
    wrong = "000000" if mailer.last_code() != "000000" else "111111"

    first = h.client.post("/api/v1/auth/signup/verify", json={"email": "ada@example.com", "code": wrong})
    assert first.status_code == 422
    assert first.json()["error"]["code"] == "INVALID_CODE"
    assert first.json()["error"]["details"]["attemptsRemaining"] == 4
    for _ in range(4):
        h.client.post("/api/v1/auth/signup/verify", json={"email": "ada@example.com", "code": wrong})

    locked = h.client.post("/api/v1/auth/signup/verify", json={"email": "ada@example.com",
                                                               "code": mailer.last_code()})
    assert locked.status_code == 410
    assert locked.json()["error"]["code"] == "VERIFICATION_EXPIRED"


def test_resend_issues_a_new_code_and_resets_attempts() -> None:
    h, mailer = make_harness()
    h.client.post("/api/v1/auth/signup", json=SIGNUP)
    wrong = "000000" if mailer.last_code() != "000000" else "111111"
    h.client.post("/api/v1/auth/signup/verify", json={"email": "ada@example.com", "code": wrong})

    assert h.client.post("/api/v1/auth/signup/resend", json={"email": "ada@example.com"}).status_code == 204
    assert len(mailer.sent) == 2
    pending = h.mongo.database(AUTH_DB)["pending_signups"].find_one({"email": "ada@example.com"})
    assert pending["attempts"] == 0
    assert h.client.post("/api/v1/auth/signup/verify", json={"email": "ada@example.com",
                                                             "code": mailer.last_code()}).status_code == 201


def test_expired_code_is_rejected() -> None:
    h, mailer = make_harness()
    h.client.post("/api/v1/auth/signup", json=SIGNUP)
    h.clock.advance(timedelta(minutes=11).total_seconds())

    response = h.client.post("/api/v1/auth/signup/verify", json={"email": "ada@example.com",
                                                                 "code": mailer.last_code()})
    assert response.status_code == 410


def test_resend_without_pending_signup_is_not_found() -> None:
    h, _ = make_harness()
    assert h.client.post("/api/v1/auth/signup/resend", json={"email": "nobody@example.com"}).status_code == 404


def test_signup_validation_and_duplicates() -> None:
    h, mailer = make_harness()
    short = h.client.post("/api/v1/auth/signup", json={**SIGNUP, "password": "short"})
    assert short.status_code == 422
    assert short.json()["error"]["details"]["fields"][0]["field"] == "password"
    assert h.client.post("/api/v1/auth/signup", json={**SIGNUP, "email": "not-an-email"}).status_code == 422
    assert h.client.post("/api/v1/auth/signup", json={**SIGNUP, "college": ""}).status_code == 422

    sign_up(h, mailer)
    again = h.client.post("/api/v1/auth/signup", json=SIGNUP)
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "ACCOUNT_EXISTS"


def test_mail_failure_returns_503_and_leaves_no_pending_record() -> None:
    h, mailer = make_harness()
    mailer.fail = True

    response = h.client.post("/api/v1/auth/signup", json=SIGNUP)

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "SERVICE_UNAVAILABLE"
    assert h.mongo.database(AUTH_DB)["pending_signups"].count_documents({}) == 0


def test_colleges_list_includes_master_list_and_user_additions() -> None:
    h, mailer = make_harness()
    before = h.client.get("/api/v1/colleges").json()
    assert before["otherValue"] == "__other__"
    assert len(before["items"]) > 1000
    assert "Somewhere College" not in before["items"]

    sign_up(h, mailer)  # college "Analytical Engine Institute"
    h.clock.advance(301)
    assert "Analytical Engine Institute" in h.client.get("/api/v1/colleges").json()["items"]


def test_signup_is_rate_limited_per_ip_and_email() -> None:
    h, _ = make_harness(settings={"rate_limits_enabled": True})
    statuses = [h.client.post("/api/v1/auth/signup", json={**SIGNUP, "password": "x"}).status_code
                for _ in range(9)]
    assert statuses[:8] == [422] * 8  # the classic app's 8 a minute
    assert statuses[8] == 429
    other = h.client.post("/api/v1/auth/signup", json={**SIGNUP, "email": "other@example.com", "password": "x"})
    assert other.status_code == 422  # a different email has its own bucket
