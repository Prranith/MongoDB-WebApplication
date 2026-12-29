"""The contracts identity offers other services: UserDirectory and IdentityAdmin."""

from __future__ import annotations

from codeleaf.contracts.events import UserDeleted
from codeleaf.contracts.identity import IdentityAdmin, UserDirectory
from codeleaf.services.identity.tests.support import make_harness, sign_up


def _ids(h, mailer):
    ada = sign_up(h, mailer, email="ada@example.com")
    bob = sign_up(h, mailer, email="bob@example.com", name="Bob Builder")
    return ada, bob, ada.get("/api/v1/users/me").json()["id"], bob.get("/api/v1/users/me").json()["id"]


def test_user_directory_resolves_summaries() -> None:
    h, mailer = make_harness()
    _, _, ada_id, bob_id = _ids(h, mailer)
    directory = h.container.resolve(UserDirectory)

    ada = directory.get(ada_id)
    assert (ada.email, ada.name, ada.status) == ("ada@example.com", "Ada Lovelace", "active")
    assert directory.get("missing") is None
    assert set(directory.get_many([ada_id, bob_id, "nope"])) == {ada_id, bob_id}


def test_admin_lists_filters_and_inspects_users() -> None:
    h, mailer = make_harness()
    _, _, ada_id, _ = _ids(h, mailer)
    admin = h.container.resolve(IdentityAdmin)

    page = admin.list_users(limit=1)
    assert len(page.items) == 1 and page.next_cursor and page.total == 2
    assert page.items[0].email == "bob@example.com"  # newest first
    assert [u.email for u in admin.list_users(limit=1, cursor=page.next_cursor).items] == ["ada@example.com"]
    assert [u.email for u in admin.list_users(query="bob@").items] == ["bob@example.com"]
    detail = admin.user_detail(ada_id)
    assert detail.user.email == "ada@example.com"
    assert len(detail.sessions) == 1
    assert detail.auth_events[0]["kind"] == "signup"
    assert detail.profile["avatar"] == ""  # no photo uploaded; the drawer shows initials
    assert admin.stats()["users"] == 2


def test_admin_suspension_revokes_sessions_and_blocks_login() -> None:
    h, mailer = make_harness()
    ada, _, ada_id, _ = _ids(h, mailer)
    admin = h.container.resolve(IdentityAdmin)
    assert ada.get("/api/v1/users/me").status_code == 200

    assert admin.set_status(ada_id, "suspended").status == "suspended"

    assert ada.get("/api/v1/users/me").status_code == 401  # local cache invalidated, no wait
    assert admin.list_users(status="suspended").items[0].id == ada_id


def test_admin_revoke_and_delete() -> None:
    h, mailer = make_harness()
    ada, bob, ada_id, bob_id = _ids(h, mailer)
    admin = h.container.resolve(IdentityAdmin)

    assert admin.revoke_sessions(ada_id) == 1
    assert ada.get("/api/v1/users/me").status_code == 401

    admin.delete_user(bob_id)
    assert bob.get("/api/v1/users/me").status_code == 401
    deleted = h.events.of_type(UserDeleted)[-1]
    assert deleted.user_id == bob_id and deleted.email.startswith("bob")
    assert any(e["kind"] == "account_deleted" for e in admin.recent_auth_events())


def test_admin_account_activity_summarises_sessions_without_secrets() -> None:
    h, mailer = make_harness()
    _, _, ada_id, bob_id = _ids(h, mailer)
    admin = h.container.resolve(IdentityAdmin)

    found = admin.account_activity([ada_id, bob_id, "missing", ada_id])
    assert set(found) == {ada_id, bob_id}
    ada_activity = found[ada_id]
    assert ada_activity.email == "ada@example.com" and ada_activity.name == "Ada Lovelace"
    assert ada_activity.active_sessions >= 1 and ada_activity.last_seen_at is not None
    assert ada_activity.providers == ("password",)
    assert not hasattr(ada_activity, "password_hash")
    stats = admin.stats()
    assert stats["activeSessions"] == 2 and stats["onlineUsers"] == 2


def test_admin_stats_count_accounts_created_in_the_last_day() -> None:
    from datetime import UTC, datetime, timedelta

    from codeleaf.common.clock import Clock

    h, mailer = make_harness()
    _ids(h, mailer)
    admin = h.container.resolve(IdentityAdmin)
    assert admin.stats()["newUsers24h"] == 2

    class _Later(Clock):
        def now(self) -> datetime:
            return datetime.now(UTC) + timedelta(hours=25)

    admin._clock = _Later()  # noqa: SLF001 - a day later nobody is new
    assert admin.stats()["newUsers24h"] == 0
