"""What an administrator can do to accounts, and how the operators' list is searched."""

from __future__ import annotations

from datetime import timedelta

import pytest

from codeleaf.common.errors import Conflict, NotFound, UpstreamFailed, ValidationFailed
from codeleaf.contracts.events import UserRegistered
from codeleaf.contracts.identity import AccountAdmin, IdentityAdmin, UserFilter
from codeleaf.services.identity.tests.support import PASSWORD, make_harness, sign_up, users_collection


@pytest.fixture
def world():
    h, mailer = make_harness()
    client = sign_up(h, mailer)
    return h, mailer, client, client.get("/api/v1/users/me").json()["id"]


def test_edits_follow_the_profile_rules_and_report_before_and_after(world) -> None:
    h, _, client, ada = world
    accounts = h.container.resolve(AccountAdmin)
    change = accounts.update_account(ada, {"name": "Ada King", "college": "Turing College"})
    assert change.before == {"name": "Ada Lovelace", "college": "Analytical Engine Institute"}
    assert change.after == {"name": "Ada King", "college": "Turing College"} and change.user.name == "Ada King"
    assert client.get("/api/v1/users/me").json()["name"] == "Ada King"
    for bad in ({}, {"name": ""}, {"email": "x@example.com"}, {"passwordHash": "x"}):
        with pytest.raises(ValidationFailed):
            accounts.update_account(ada, bad)
    with pytest.raises(NotFound):
        accounts.update_account("missing", {"name": "Nobody"})


def test_an_unverified_account_is_signed_out_until_it_is_verified_again(world) -> None:
    h, _, client, ada = world
    accounts = h.container.resolve(AccountAdmin)
    assert accounts.update_account(ada, {"email_verified": False}).after == {"email_verified": False}
    assert client.get("/api/v1/users/me").status_code == 401
    login = {"email": "ada@example.com", "password": PASSWORD}
    assert client.post("/api/v1/auth/sessions", json=login).status_code >= 400
    accounts.update_account(ada, {"email_verified": True})
    assert client.post("/api/v1/auth/sessions", json=login).is_success


def test_an_invited_person_chooses_their_own_password(world) -> None:
    h, mailer, _, _ = world
    accounts = h.container.resolve(AccountAdmin)
    user, invited = accounts.create_account(name="Grace Hopper", email="Grace@Example.com", college="Navy")
    assert invited and user.email == "grace@example.com" and mailer.sent[-1].to and h.events.of_type(UserRegistered)
    token = mailer.last_reset_token()
    done = h.anonymous().post("/api/v1/auth/password/reset", json={"token": token, "newPassword": PASSWORD,
                                                                   "password": PASSWORD})
    assert done.is_success, done.text
    assert h.anonymous().post("/api/v1/auth/sessions",
                              json={"email": "grace@example.com", "password": PASSWORD}).is_success
    with pytest.raises(Conflict):
        accounts.create_account(name="Grace Hopper", email="grace@example.com", college="Navy")
    mailer.fail = True
    _, invited = accounts.create_account(name="Late Mail", email="late@example.com", college="Navy")
    assert invited is False   # the account exists; the invitation can be sent again as a reset link


def test_a_reset_link_goes_to_the_owner_only(world) -> None:
    h, mailer, _, ada = world
    accounts = h.container.resolve(AccountAdmin)
    assert accounts.send_password_reset(ada) == "ada@example.com" and mailer.last_reset_token()
    mailer.fail = True
    with pytest.raises(UpstreamFailed) as failed:
        accounts.send_password_reset(ada)
    assert failed.value.code == "EMAIL_NOT_SENT"
    h.container.resolve(IdentityAdmin).set_status(ada, "suspended")
    with pytest.raises(Conflict) as suspended:
        accounts.send_password_reset(ada)
    assert suspended.value.code == "ACCOUNT_SUSPENDED"


def test_one_session_is_ended_and_the_others_go_on(world) -> None:
    h, _, first, ada = world
    second = h.anonymous()
    second.post("/api/v1/auth/sessions", json={"email": "ada@example.com", "password": PASSWORD})
    admin, accounts = h.container.resolve(IdentityAdmin), h.container.resolve(AccountAdmin)
    sessions = admin.user_detail(ada).sessions
    assert len(sessions) == 2 and all(len(s["id"]) == 12 for s in sessions)
    assert accounts.revoke_session(ada, sessions[0]["id"]) is True
    assert sorted(c.get("/api/v1/users/me").status_code for c in (first, second)) == [200, 401]
    assert accounts.revoke_session(ada, sessions[0]["id"]) is False
    assert accounts.revoke_session(ada, "") is False
    with pytest.raises(NotFound):
        accounts.revoke_session("missing", sessions[1]["id"])


@pytest.fixture
def crowd(world):
    h, mailer, *_ = world
    for name, email in (("Zed", "b@example.com"), ("Bob", "z@example.com"), ("Bob", "m@example.com"),
                        ("Cy", "c@example.com")):
        h.clock.advance(3600)
        sign_up(h, mailer, email=email, name=name)
    return h, h.container.resolve(IdentityAdmin)


@pytest.mark.parametrize(("sort", "expected"), [
    ("newest", ["c", "m", "z", "b", "ada"]), ("oldest", ["ada", "b", "z", "m", "c"]),
    ("email", ["ada", "b", "c", "m", "z"]), ("name", ["ada", None, None, "c", "b"])])
def test_every_sort_pages_without_gaps(crowd, sort: str, expected: list) -> None:
    _, admin = crowd
    seen, cursor = [], None
    while True:
        page = admin.list_users(limit=2, cursor=cursor, sort=sort)
        seen += [u.email.split("@")[0] for u in page.items]
        cursor = page.next_cursor
        if not cursor:
            break
    assert len(seen) == len(set(seen)) == 5
    assert all(want in (None, got) for want, got in zip(expected, seen, strict=True))


def test_filters_narrow_the_list_and_count_what_matches(crowd) -> None:
    h, admin = crowd
    page = admin.list_users(query="bob", limit=1)
    assert page.total == 5 and page.matched == 2 and page.next_cursor
    unverified = users_collection(h).find_one({"email": "c@example.com"})["_id"]
    users_collection(h).update_one({"_id": unverified}, {"$set": {"emailVerified": False, "college": "MIT (x)"}})

    def emails(**filters) -> list[str]:
        return [u.email.split("@")[0] for u in admin.list_users(filters=UserFilter(**filters)).items]

    assert emails(verified=False) == ["c"] and len(emails(verified=True)) == 4
    assert emails(college="mit (X)") == ["c"] and emails(college="MIT") == []
    now = h.clock.now()
    assert emails(created_after=now - timedelta(minutes=30)) == ["c"]
    assert emails(created_before=now - timedelta(hours=3, minutes=30)) == ["ada"]
    assert emails(online=True) == ["c"]
    with pytest.raises(ValidationFailed):
        admin.list_users(sort="height")


def test_sign_in_events_are_filtered(crowd) -> None:
    h, admin = crowd
    h.anonymous().post("/api/v1/auth/sessions", json={"email": "c@example.com", "password": "wrong"})
    failed = admin.recent_auth_events(success=False)
    assert failed and all(not e["success"] and e["id"] for e in failed)
    assert {e["kind"] for e in admin.recent_auth_events(kind="signup")} == {"signup"}
    user = admin.list_users(query="b@example.com").items[-1]
    assert {e["userId"] for e in admin.recent_auth_events(user_id=user.id)} == {user.id}
    early = admin.recent_auth_events(until=h.clock.now() - timedelta(hours=2))
    assert early and len(early) < len(admin.recent_auth_events())
