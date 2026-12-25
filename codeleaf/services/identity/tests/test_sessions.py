from __future__ import annotations

from datetime import UTC, datetime

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.security import PrincipalResolver
from codeleaf.services.identity.application.deletion import AccountDeletion
from codeleaf.services.identity.application.passwords import PasswordService
from codeleaf.services.identity.domain.model import ClientInfo, User
from codeleaf.services.identity.domain.policies import PasswordPolicy
from codeleaf.services.identity.tests.support import AUTH_DB, PASSWORD, make_harness, sign_up, users_collection


def _login(client, email="ada@example.com", password=PASSWORD):
    return client.post("/api/v1/auth/sessions", json={"email": email, "password": password})


def test_login_sets_cookie_and_session_endpoint_reports_user() -> None:
    h, mailer = make_harness()
    sign_up(h, mailer)
    client = h.anonymous()

    response = _login(client, email="  ADA@example.com ")

    assert response.status_code == 201
    assert response.json()["user"]["email"] == "ada@example.com"
    assert "codeleaf_session=" in response.headers["set-cookie"]
    session = client.get("/api/v1/auth/session")
    assert session.headers["cache-control"] == "no-store"
    assert session.json()["authenticated"] is True


def test_session_record_stores_only_the_token_hash() -> None:
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    token = client.cookies.get("codeleaf_session")

    [doc] = list(h.mongo.database(AUTH_DB)["sessions"].find())
    assert doc["_id"] != token and len(doc["_id"]) == 64
    assert set(doc) >= {"userId", "createdAt", "lastSeenAt", "expiresAt", "ip", "userAgent"}


def test_wrong_password_and_unknown_user_look_the_same_and_are_audited() -> None:
    h, mailer = make_harness()
    sign_up(h, mailer)

    wrong = _login(h.anonymous(), password="not the password")
    unknown = _login(h.anonymous(), email="ghost@example.com")

    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()
    assert wrong.json()["error"]["code"] == "INVALID_CREDENTIALS"
    failures = list(h.mongo.database(AUTH_DB)["auth_events"].find({"kind": "login", "success": False}))
    assert len(failures) == 2
    assert all(f["reason"] == "invalid_credentials" and "expireAt" in f for f in failures)


def test_suspended_and_unverified_accounts_get_clear_errors() -> None:
    h, mailer = make_harness()
    sign_up(h, mailer)
    users_collection(h).update_one({"email": "ada@example.com"}, {"$set": {"status": "suspended"}})
    suspended = _login(h.anonymous())
    assert suspended.status_code == 403 and suspended.json()["error"]["code"] == "ACCOUNT_SUSPENDED"

    users_collection(h).update_one({"email": "ada@example.com"},
                                   {"$set": {"status": "active", "emailVerified": False}})
    unverified = _login(h.anonymous())
    assert unverified.status_code == 403 and unverified.json()["error"]["code"] == "EMAIL_NOT_VERIFIED"


def test_logout_revokes_session_immediately_and_clears_cookie() -> None:
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    token = client.cookies.get("codeleaf_session")
    assert client.get("/api/v1/users/me").status_code == 200  # warms the principal cache

    response = client.delete("/api/v1/auth/sessions/current")

    assert response.status_code == 204
    assert 'codeleaf_session=""' in response.headers["set-cookie"] or "Max-Age=0" in response.headers["set-cookie"]
    replay = h.anonymous()
    replay.cookies.set("codeleaf_session", token)
    assert replay.get("/api/v1/users/me").status_code == 401
    assert h.mongo.database(AUTH_DB)["sessions"].count_documents({}) == 0


def test_resolver_caches_and_touches_last_seen_rarely() -> None:
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    token = client.cookies.get("codeleaf_session")
    resolver = h.container.resolve(PrincipalResolver)
    sessions = h.mongo.database(AUTH_DB)["sessions"]
    first_seen = sessions.find_one()["lastSeenAt"]

    assert resolver.resolve(token).email == "ada@example.com"
    h.clock.advance(60)
    resolver.resolve(token)
    assert sessions.find_one()["lastSeenAt"] == first_seen  # no write within 5 minutes

    h.clock.advance(300)
    resolver.resolve(token)
    assert sessions.find_one()["lastSeenAt"] > first_seen


def test_suspension_takes_effect_after_the_cache_window() -> None:
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    assert client.get("/api/v1/users/me").status_code == 200
    users_collection(h).update_one({"email": "ada@example.com"}, {"$set": {"status": "suspended"}})

    h.clock.advance(16)

    assert client.get("/api/v1/users/me").status_code == 401


def test_expired_session_is_rejected() -> None:
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    h.mongo.database(AUTH_DB)["sessions"].update_many(
        {}, {"$set": {"expiresAt": datetime(2000, 1, 1, tzinfo=UTC)}})
    h.clock.advance(16)

    assert client.get("/api/v1/auth/session").json() == {"authenticated": False, "user": None}


def test_existing_werkzeug_accounts_can_sign_in_and_are_upgraded() -> None:
    security = pytest.importorskip("werkzeug.security")
    h, _ = make_harness()
    users_collection(h).insert_one({
        "email": "legacy@example.com", "name": "Legacy", "providers": ["password"], "status": "active",
        "emailVerified": True,
        "passwordHash": security.generate_password_hash(PASSWORD, method="pbkdf2:sha256:1000")})

    assert _login(h.anonymous(), email="legacy@example.com").status_code == 201
    assert users_collection(h).find_one({"email": "legacy@example.com"})["passwordHash"].startswith("scrypt:")
    assert _login(h.anonymous(), email="legacy@example.com").status_code == 201


def test_login_is_rate_limited() -> None:
    h, _ = make_harness(settings={"rate_limits_enabled": True})
    statuses = [_login(h.anonymous(), email="ghost@example.com").status_code for _ in range(9)]
    assert statuses[:8] == [401] * 8
    assert statuses[8] == 429


# Narrow session roles -------------------------------------------------------

class _FakeRevoker:
    """Plays only ``SessionRevoker``: no SessionManager, cache or repository needed."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str | None]] = []

    def revoke_user(self, user_id: str, *, keep_token: str | None = None) -> int:
        self.calls.append((user_id, keep_token))
        return 1


class _Recorder:
    def __init__(self) -> None:
        self.calls: list[tuple] = []

    def __getattr__(self, name: str):
        return lambda *args, **kwargs: self.calls.append((name, args, kwargs))


class _Users:
    def __init__(self, user) -> None:
        self.user = user
        self.password_hash = None

    def get(self, user_id: str):
        return self.user if user_id == self.user.id else None

    def set_password(self, user_id: str, password_hash: str, now) -> bool:
        self.password_hash = password_hash
        return True

    def delete(self, user_id: str) -> bool:
        return True


class _Hasher:
    def verify(self, stored: str, password: str) -> bool:
        return stored == f"h:{password}"

    def hash(self, password: str) -> str:
        return f"h:{password}"


def test_password_change_keeps_the_current_session_through_the_revoker_port() -> None:
    revoker = _FakeRevoker()
    users = _Users(User(id="u1", email="ada@example.com", name="Ada", password_hash=f"h:{PASSWORD}"))
    service = PasswordService(users=users, resets=_Recorder(), hasher=_Hasher(), policy=PasswordPolicy(),
                              digests=_Recorder(), secrets=_Recorder(), emails=_Recorder(), sessions=revoker,
                              audit=_Recorder(), clock=FrozenClock(), reset_ttl=None)

    service.change("u1", PASSWORD, "a brand new passphrase", current_session_token="tok", client=ClientInfo())

    assert revoker.calls == [("u1", "tok")]
    assert users.password_hash == "h:a brand new passphrase"


def test_account_deletion_signs_out_everywhere_through_the_revoker_port() -> None:
    revoker, events = _FakeRevoker(), _Recorder()
    deletion = AccountDeletion(users=_Users(User(id="u1", email="ada@example.com", name="Ada")), sessions=revoker,
                               pending=_Recorder(), resets=_Recorder(), audit=_Recorder(), events=events)

    deletion.delete("u1", ClientInfo())

    assert revoker.calls == [("u1", None)]
    assert events.calls[0][0] == "publish"
