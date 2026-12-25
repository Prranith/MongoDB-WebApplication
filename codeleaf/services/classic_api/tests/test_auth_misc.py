"""Classic auth, analytics and editor-assist routes answer in the original shapes."""

from __future__ import annotations

import json

import httpx
from fastapi.testclient import TestClient

from codeleaf.app.testing import Harness
from codeleaf.contracts.notification import Mailer
from codeleaf.services.identity.tests.support import PASSWORD, FakeMailer

USER_KEYS = ["avatar", "bio", "college", "cover", "createdAt", "email", "emailVerified", "id", "linkedin", "links",
             "name", "phone", "preferences", "providers"]
SIGNUP = {"name": "Ada Lovelace", "email": "ada@example.com", "password": PASSWORD, "college": "Engine Institute"}


def make() -> tuple[Harness, FakeMailer]:
    mailer = FakeMailer()
    return Harness(["identity", "analytics", "classic_api"], fakes={Mailer: mailer}), mailer


def sign_up(h: Harness, mailer: FakeMailer, client: TestClient | None = None, **overrides: str) -> TestClient:
    client = client or h.anonymous()
    body = {**SIGNUP, **overrides}
    assert client.post("/api/auth/register", json=body).status_code == 201
    verified = client.post("/api/auth/verify-email", json={"email": body["email"], "code": mailer.last_code()})
    assert verified.status_code == 200, verified.text
    return client


# Sessions ------------------------------------------------------------------------------------
def test_me_when_signed_out() -> None:
    h, _ = make()
    response = h.anonymous().get("/api/auth/me")
    assert response.status_code == 200
    assert response.json() == {"authenticated": False, "required": False, "user": None}
    assert "no-store" in response.headers["cache-control"]


def test_register_verify_me_logout_login_flow() -> None:
    h, mailer = make()
    client = h.anonymous()
    started = client.post("/api/auth/register", json=SIGNUP)
    assert started.status_code == 201
    assert started.json() == {"authenticated": False, "verificationRequired": True, "email": "ada@example.com"}

    verified = client.post("/api/auth/verify-email", json={"email": "ada@example.com", "code": mailer.last_code()})
    assert verified.status_code == 200 and "codeleaf_session=" in verified.headers["set-cookie"]
    body = verified.json()
    assert body["authenticated"] is True and sorted(body["user"]) == USER_KEYS
    assert body["user"]["emailVerified"] is True and body["user"]["providers"] == ["password"]

    me = client.get("/api/auth/me").json()
    assert me["authenticated"] is True and me["user"]["email"] == "ada@example.com"

    out = client.post("/api/auth/logout")
    assert out.json() == {"authenticated": False} and "codeleaf_session=" in out.headers["set-cookie"]
    assert client.get("/api/auth/me").json()["authenticated"] is False

    login = client.post("/api/auth/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert login.status_code == 200 and login.json()["user"]["name"] == "Ada Lovelace"
    assert client.get("/api/auth/me").json()["authenticated"] is True


def test_auth_errors_use_classic_status_and_flat_body() -> None:
    h, mailer = make()
    client = h.anonymous()
    bad = client.post("/api/auth/login", json={"email": "nobody@example.com", "password": "wrong password"})
    assert bad.status_code == 401 and isinstance(bad.json()["error"], str)
    assert client.post("/api/auth/register", json={**SIGNUP, "name": "A"}).status_code == 400
    assert client.post("/api/auth/register", json={}).status_code == 400
    client.post("/api/auth/register", json=SIGNUP)
    wrong = "000000" if mailer.last_code() != "000000" else "111111"
    response = client.post("/api/auth/verify-email", json={"email": "ada@example.com", "code": wrong})
    assert response.status_code == 400 and response.json()["error"] == "Incorrect verification code."


def test_resend_verification() -> None:
    h, mailer = make()
    client = h.anonymous()
    client.post("/api/auth/register", json=SIGNUP)
    assert client.post("/api/auth/resend-verification", json={"email": "ada@example.com"}).json() == {"sent": True}
    assert len(mailer.sent) == 2
    assert client.post("/api/auth/resend-verification", json={"email": "x@example.com"}).status_code == 400


def test_colleges() -> None:
    h, _ = make()
    body = h.anonymous().get("/api/auth/colleges").json()
    assert sorted(body) == ["colleges", "otherValue"] and body["otherValue"] == "__other__"
    assert isinstance(body["colleges"], list)


# Passwords ---------------------------------------------------------------------------------------
def test_forgot_and_reset_password() -> None:
    h, mailer = make()
    sign_up(h, mailer)
    client = h.anonymous()
    forgot = client.post("/api/auth/forgot-password", json={"email": "ada@example.com"})
    assert forgot.json() == {"sent": True,
                             "message": "If an account exists for that email, a reset link has been sent."}
    assert client.post("/api/auth/forgot-password", json={"email": "ghost@example.com"}).json()["sent"] is True
    token = mailer.last_reset_token()
    assert client.post("/api/auth/reset-password", json={"token": "bad", "newPassword": "new password 1"}
                       ).status_code == 400
    assert client.post("/api/auth/reset-password", json={"token": token, "newPassword": "new password 1"}
                       ).json() == {"reset": True}
    assert client.post("/api/auth/login", json={"email": "ada@example.com", "password": "new password 1"}
                       ).status_code == 200


def test_change_password() -> None:
    h, mailer = make()
    client = sign_up(h, mailer)
    wrong = client.post("/api/auth/change-password", json={"currentPassword": "nope nope", "newPassword": "x" * 12})
    assert wrong.status_code == 400 and wrong.json()["error"]
    ok = client.post("/api/auth/change-password", json={"currentPassword": PASSWORD, "newPassword": "brand new pass"})
    assert ok.json() == {"changed": True}
    assert client.get("/api/auth/me").json()["authenticated"] is True
    assert h.anonymous().post("/api/auth/change-password", json={}).json()["code"] == "AUTH_REQUIRED"


# Profiles -------------------------------------------------------------------------------------------
def test_profile_get_and_update() -> None:
    h, mailer = make()
    client = sign_up(h, mailer)
    assert sorted(client.get("/api/auth/profile").json()["user"]) == USER_KEYS
    updated = client.put("/api/auth/profile", json={
        "name": "Ada King", "bio": "Notes", "college": "Engine Institute",
        "links": [{"label": "", "url": "https://ada.dev"}, {"label": "bad", "url": "ftp://x"}]})
    assert updated.status_code == 200
    user = updated.json()["user"]
    assert user["name"] == "Ada King" and user["links"] == [{"label": "Website", "url": "https://ada.dev"}]
    assert client.put("/api/auth/profile", json={"name": "A"}).status_code == 400
    anon = h.anonymous().get("/api/auth/profile")
    assert anon.status_code == 401 and anon.json() == {"error": "Authentication required", "code": "AUTH_REQUIRED"}


def test_search_and_member_profile() -> None:
    h, mailer = make()
    ada = sign_up(h, mailer)
    sign_up(h, mailer, name="Grace Hopper", email="grace@example.com")
    found = ada.get("/api/auth/search?q=grace").json()
    assert found["hasMore"] is False and found["nextOffset"] is None
    [grace] = found["users"]
    assert sorted(grace) == ["avatar", "bio", "college", "id", "links", "name"]
    assert ada.get("/api/auth/search?q=").json() == {"users": []}
    assert h.anonymous().get("/api/auth/search?q=grace").status_code == 401

    profile = ada.get(f"/api/auth/profile/{grace['id']}").json()["profile"]
    assert profile["name"] == "Grace Hopper" and profile["email"] == ""  # other members' email stays private
    assert ada.get("/api/auth/profile/nope").status_code == 404
    assert h.anonymous().get(f"/api/auth/profile/{grace['id']}").status_code == 401


def test_delete_account() -> None:
    h, mailer = make()
    client = sign_up(h, mailer)
    response = client.delete("/api/auth/account")
    assert response.json() == {"deleted": True, "authenticated": False}
    assert client.get("/api/auth/me").json()["authenticated"] is False
    assert h.anonymous().delete("/api/auth/account").status_code == 401


# Analytics --------------------------------------------------------------------------------------------
def test_analytics_launch_stats_heartbeat() -> None:
    h, _ = make()
    client = h.anonymous()
    launch = client.post("/api/analytics/launch", json={"client_id": "client-0001"}).json()
    assert sorted(launch) == ["active_users", "last_visited", "total_visits"] and launch["total_visits"] == 1
    assert client.post("/api/analytics/launch", json={}).json()["total_visits"] == 2
    stats = client.get("/api/analytics?client_id=client-0001").json()
    assert stats["client_id"] == "client-0001" and stats["total_visits"] == 2
    assert {"active_users", "collection_visits", "queries_executed", "total_profile_visits"} <= set(stats)
    assert client.post("/api/analytics/heartbeat", json={"client_id": "client-0001"}).json() == {"status": "ok"}
    assert client.post("/api/analytics/heartbeat", json={}).json() == {"status": "ok"}


# Editor assist -------------------------------------------------------------------------------------------
def assistant(handler=None, env: dict[str, str] | None = None) -> Harness:
    handler = handler or (lambda request: httpx.Response(500))
    return Harness(["assistant", "classic_api"], env={"AI_MIN_INTERVAL_SECONDS": "0", **(env or {})},
                   fakes={httpx.BaseTransport: httpx.MockTransport(handler)})


def test_editor_assist_review_shape() -> None:
    review = {"summary": "s", "suggestion": "fix it", "corrected_code": "print(2)",
              "line_notes": [{"line": 1, "note": "use 2"}, "general"]}
    h = assistant(lambda r: httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(review)}}]}),
                  env={"GROQ_API_KEY": "k"})
    client = h.login_as("u1")
    body = client.post("/api/ai/editor-assist", json={"code": "print(1)", "request": "fix", "autoFill": True}).json()
    assert body == {"status": "ok", "provider": "groq", "summary": "s", "suggestion": "fix it",
                    "corrected_code": "print(2)", "line_notes": ["Line 1: use 2", "general"]}


def test_editor_assist_errors() -> None:
    client = assistant().login_as("u1")
    none = client.post("/api/ai/editor-assist", json={"code": "x"})
    assert none.status_code == 503 and none.json() == {
        "status": "error", "error": "No AI provider is configured. Set GEMINI_API_KEY or GROQ_API_KEY on the server."}
    empty = client.post("/api/ai/editor-assist", json={"code": "  "})
    assert empty.status_code == 400 and empty.json()["status"] == "error"
    assert client.post("/api/ai/editor-assist", json={"code": "x" * 120001}).status_code == 413


def test_editor_assist_answers_signed_out_users_like_the_classic_app() -> None:
    none = assistant().anonymous().post("/api/ai/editor-assist", json={"code": "x"})
    assert none.status_code == 503 and none.json()["error"].startswith("No AI provider is configured")
    reply = {"choices": [{"message": {"content": json.dumps({"summary": "s", "suggestion": "ok"})}}]}
    h = assistant(lambda r: httpx.Response(200, json=reply), env={"GROQ_API_KEY": "k"})
    body = h.anonymous().post("/api/ai/editor-assist", json={"code": "print(1)"}).json()
    assert body["status"] == "ok" and body["summary"] == "s"


def test_emailed_reset_link_opens_the_classic_reset_form() -> None:
    h, _ = make()
    response = h.anonymous().get("/reset-password?token=a b", follow_redirects=False)
    assert response.status_code == 302 and response.headers["location"] == "/?reset=a%20b"
