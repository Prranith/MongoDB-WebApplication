from __future__ import annotations

from codeleaf.common.ids import sha256_hex
from codeleaf.app.testing import Harness
from codeleaf.services.admin.tests.fakes import ADMIN_EMAIL, ADMIN_PASSWORD, Console, all_fakes, console

LOGIN = "/api/v1/admin/auth/sessions"
SESSION = "/api/v1/admin/auth/session"


def _audit(harness: Harness) -> list[dict]:
    return list(harness.mongo.database("codeleaf_admin")["audit_events"].find({}, {"_id": 0}))


def test_sign_in_sets_a_strict_admin_only_cookie() -> None:
    harness = console()
    response = harness.client.post(LOGIN, json={"email": " OPS@example.com ", "password": ADMIN_PASSWORD})

    assert response.status_code == 201
    body = response.json()
    assert body["admin"] == {"email": ADMIN_EMAIL, "role": "super_admin"}
    assert body["csrfToken"] and body["expiresAt"].endswith("Z")
    cookie = response.headers["set-cookie"]
    for attribute in ("codeleaf_admin=", "HttpOnly", "Path=/api/v1/admin", "SameSite=strict", "Max-Age=28800"):
        assert attribute in cookie
    assert response.headers["Cache-Control"] == "no-store"


def test_session_record_keeps_only_hashes_and_the_role() -> None:
    harness = console(role="auditor")
    response = harness.client.post(LOGIN, json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD})
    token = response.cookies["codeleaf_admin"]

    record = harness.mongo.database("codeleaf_admin")["sessions"].find_one({})
    assert record["_id"] == sha256_hex(token)
    assert record["role"] == "auditor"
    assert record["csrfHash"] == sha256_hex(response.json()["csrfToken"])
    assert token not in str(record)


def test_wrong_password_and_unknown_email_are_refused_and_audited() -> None:
    harness = console()
    wrong = harness.client.post(LOGIN, json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD.strip()})
    unknown = harness.client.post(LOGIN, json={"email": "who@example.com", "password": ADMIN_PASSWORD})

    for response in (wrong, unknown):
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "ADMIN_INVALID_CREDENTIALS"
    outcomes = [(e["action"], e["outcome"], e["adminEmail"]) for e in _audit(harness)]
    assert ("admin.sign_in", "failed", ADMIN_EMAIL) in outcomes
    assert ("admin.sign_in", "failed", "who@example.com") in outcomes


def test_sign_in_is_unavailable_when_no_admin_is_configured() -> None:
    harness = Harness(services=["admin"])
    response = harness.client.post(LOGIN, json={"email": ADMIN_EMAIL, "password": "x"})

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "ADMIN_NOT_CONFIGURED"


def test_console_requires_a_session() -> None:
    harness = console(fakes=all_fakes())
    for path in (SESSION, "/api/v1/admin/overview", "/api/v1/admin/users"):
        response = harness.client.get(path)
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "ADMIN_AUTH_REQUIRED"


def test_a_user_session_cookie_is_not_an_admin_session() -> None:
    harness = console()
    client = harness.login_as("u1")

    assert client.get(SESSION).status_code == 401


def test_session_endpoint_returns_the_same_csrf_token_after_reload() -> None:
    harness = console()
    admin = Console(harness)

    body = admin.get(SESSION).json()
    assert body["csrfToken"] == admin.csrf
    assert body["admin"]["role"] == "super_admin"


def test_session_expires_after_its_ttl() -> None:
    harness = console(env={"ADMIN_SESSION_TTL_SECONDS": "900"})
    admin = Console(harness)
    assert admin.get(SESSION).status_code == 200

    harness.clock.advance(901)
    assert admin.get(SESSION).status_code == 401


def test_writes_need_the_matching_csrf_token() -> None:
    harness = console(fakes=all_fakes())
    admin = Console(harness)
    url = "/api/v1/admin/users/u1/sessions/revoke"

    missing = admin.client.post(url)
    wrong = admin.client.post(url, headers={"X-CSRF-Token": "nope"})
    right = admin.write("POST", url)

    assert missing.status_code == wrong.status_code == 403
    assert missing.json()["error"]["code"] == "ADMIN_CSRF_FAILED"
    assert right.status_code == 200


def test_read_only_roles_cannot_write_and_the_attempt_is_audited() -> None:
    harness = console(role="support_admin", fakes=all_fakes())
    admin = Console(harness)

    assert admin.get("/api/v1/admin/users").status_code == 200
    response = admin.write("POST", "/api/v1/admin/exams/12345678900/end")
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "ADMIN_FORBIDDEN"
    denied = [e for e in _audit(harness) if e["outcome"] == "denied"]
    assert denied and denied[0]["target"] == "POST /api/v1/admin/exams/12345678900/end"


def test_role_comes_from_the_server_record_not_the_client() -> None:
    harness = console(role="auditor", fakes=all_fakes())
    admin = Console(harness)
    admin.client.cookies.set("admin_role", "super_admin")

    response = admin.write("DELETE", "/api/v1/admin/users/u1", headers={"X-Admin-Role": "super_admin"})
    assert response.status_code == 403


def test_sign_out_ends_the_session() -> None:
    harness = console()
    admin = Console(harness)

    response = admin.write("DELETE", "/api/v1/admin/auth/sessions/current")
    assert response.status_code == 204
    assert 'codeleaf_admin=""' in response.headers["set-cookie"] or "Max-Age=0" in response.headers["set-cookie"]
    assert harness.mongo.database("codeleaf_admin")["sessions"].count_documents({}) == 0
    assert admin.get(SESSION).status_code == 401
    assert [e["action"] for e in _audit(harness)][-1] == "admin.sign_out"


def test_sign_in_attempts_are_rate_limited_per_ip_and_email() -> None:
    harness = console(settings={"rate_limits_enabled": True})
    statuses = [harness.client.post(LOGIN, json={"email": ADMIN_EMAIL, "password": "wrong"}).status_code
                for _ in range(7)]

    assert statuses[:6] == [401] * 6
    assert statuses[6] == 429
    other = harness.client.post(LOGIN, json={"email": "other@example.com", "password": "wrong"})
    assert other.status_code == 401
