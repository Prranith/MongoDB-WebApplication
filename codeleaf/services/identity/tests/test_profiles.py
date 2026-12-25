from __future__ import annotations

from codeleaf.contracts.events import UserDeleted
from codeleaf.services.identity.tests.support import AUTH_DB, PASSWORD, make_harness, sign_up, users_collection


def test_me_requires_sign_in_and_returns_full_account() -> None:
    h, mailer = make_harness()
    assert h.client.get("/api/v1/users/me").status_code == 401
    client = sign_up(h, mailer)

    body = client.get("/api/v1/users/me").json()

    assert set(body) == {"id", "email", "name", "avatar", "cover", "college", "bio", "phone", "links",
                         "preferences", "emailVerified", "createdAt"}
    assert body["createdAt"].endswith("Z")
    assert "passwordHash" not in body


def test_patch_updates_only_sent_fields_and_keeps_document_shape() -> None:
    h, mailer = make_harness()
    client = sign_up(h, mailer)

    response = client.patch("/api/v1/users/me", json={
        "bio": "Poet of science", "phone": "+44 20 7946 0958",
        "links": [{"label": "Site", "url": "https://ada.example"}],
        "preferences": {"profileVisibility": "public"},
        "avatar": "data:image/png;base64,AAAA"})

    assert response.status_code == 200
    body = response.json()
    assert body["name"] == "Ada Lovelace"
    assert body["bio"] == "Poet of science"
    assert body["links"] == [{"label": "Site", "url": "https://ada.example"}]
    assert body["preferences"] == {"emailNotifications": True, "assessmentReminders": True,
                                   "profileVisibility": "public"}
    doc = users_collection(h).find_one({"email": "ada@example.com"})
    assert doc["preferences"]["profileVisibility"] == "public"
    assert doc["links"] == [{"label": "Site", "url": "https://ada.example"}]
    assert "updatedAt" in doc


def test_patch_validation_errors_name_the_field() -> None:
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    cases = [
        ({"name": "A"}, "name"),
        ({"avatar": "https://not-a-data-uri"}, "avatar"),
        ({"avatar": "data:image/png;base64," + "A" * 1_500_001}, "avatar"),
        ({"links": [{"label": "x", "url": "javascript:alert(1)"}]}, "links.0.url"),
        ({"phone": "call me maybe"}, "phone"),
        ({"bio": "x" * 501}, "bio"),
        ({"college": ""}, "college"),
    ]
    for payload, field in cases:
        response = client.patch("/api/v1/users/me", json=payload)
        assert response.status_code == 422, payload
        assert response.json()["error"]["details"]["fields"][0]["field"] == field


def test_search_returns_public_fields_only_with_cursor_paging() -> None:
    h, mailer = make_harness()
    viewer = sign_up(h, mailer, email="viewer@example.com", name="Viewer Person")
    for index in range(3):
        sign_up(h, mailer, email=f"ada{index}@example.com", name=f"Ada Clone {index}")
    users_collection(h).update_one({"email": "ada2@example.com"}, {"$set": {"phone": "12345678"}})

    assert h.client.get("/api/v1/users", params={"q": "ada"}).status_code == 401
    first = viewer.get("/api/v1/users", params={"q": "ada clone", "limit": 2}).json()
    second = viewer.get("/api/v1/users", params={"q": "ada clone", "limit": 2, "cursor": first["nextCursor"]}).json()

    assert [u["name"] for u in first["items"]] == ["Ada Clone 0", "Ada Clone 1"]
    assert [u["name"] for u in second["items"]] == ["Ada Clone 2"]
    assert second["nextCursor"] is None
    for item in first["items"] + second["items"]:
        assert set(item) == {"id", "name", "avatar", "college", "bio", "links"}
    assert viewer.get("/api/v1/users", params={"q": ""}).json()["items"] == []


def test_public_profile_hides_email_from_others_but_not_from_self() -> None:
    """Regression: the old public profile endpoint leaked every member's email."""
    h, mailer = make_harness()
    ada = sign_up(h, mailer, email="ada@example.com")
    bob = sign_up(h, mailer, email="bob@example.com", name="Bob Builder")
    ada_id = ada.get("/api/v1/users/me").json()["id"]

    seen_by_bob = bob.get(f"/api/v1/users/{ada_id}").json()
    seen_by_self = ada.get(f"/api/v1/users/{ada_id}").json()

    assert seen_by_bob["email"] is None and "phone" not in seen_by_bob
    assert seen_by_self["email"] == "ada@example.com"
    assert bob.get("/api/v1/users/not-an-id").status_code == 404
    assert bob.get("/api/v1/users/0123456789abcdef01234567").status_code == 404


def test_delete_account_removes_records_by_email_and_publishes_event() -> None:
    """Regression: the old deletion cleaned up by a userId field those records never had."""
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    user_id = client.get("/api/v1/users/me").json()["id"]
    db = h.mongo.database(AUTH_DB)
    client.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    h.client.post("/api/v1/auth/signup", json={"name": "Ada Lovelace", "email": "ada@example.com",
                                               "password": PASSWORD, "college": "Somewhere"})  # 409, no record
    db["pending_signups"].insert_one({"email": "ada@example.com", "otpHash": "x"})

    response = client.delete("/api/v1/users/me")

    assert response.status_code == 204
    assert db["users"].count_documents({}) == 0
    assert db["sessions"].count_documents({}) == 0
    assert db["password_resets"].count_documents({}) == 0
    assert db["pending_signups"].count_documents({}) == 0
    assert db["auth_events"].count_documents({"kind": "account_deleted"}) == 1
    assert [e.user_id for e in h.events.of_type(UserDeleted)] == [user_id]
    assert client.get("/api/v1/users/me").status_code == 401
