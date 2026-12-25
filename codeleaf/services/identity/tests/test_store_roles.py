"""Accounts and sessions: write-path and read-model adapters play exactly their ports, over shared collections."""

from __future__ import annotations

import inspect
from datetime import UTC, datetime, timedelta

import mongomock
import pytest

from codeleaf.services.identity.application import ports
from codeleaf.services.identity.domain.model import NewUser, Session, UserStatus
from codeleaf.services.identity.infrastructure.mongo_sessions import (
    MongoSessionActivity,
    MongoSessionRepository,
    prepare_sessions,
)
from codeleaf.services.identity.infrastructure.mongo_users import MongoUserRepository, MongoUserSearch, prepare_users


def _public_methods(cls: type) -> set[str]:
    return {name for name, _ in inspect.getmembers(cls, inspect.isfunction) if not name.startswith("_")}


@pytest.mark.parametrize(("adapter", "port"), [
    (MongoUserRepository, ports.UserRepository),
    (MongoUserSearch, ports.UserSearch),
    (MongoSessionRepository, ports.SessionRepository),
    (MongoSessionActivity, ports.SessionActivity),
])
def test_each_adapter_offers_exactly_its_role(adapter: type, port: type) -> None:
    assert _public_methods(adapter) == _public_methods(port)


def test_read_models_see_what_the_write_paths_store() -> None:
    db = mongomock.MongoClient(tz_aware=True)["codeleaf_identity"]
    users_collection, sessions_collection = prepare_users(db["users"]), prepare_sessions(db["sessions"])
    users, search = MongoUserRepository(users_collection), MongoUserSearch(users_collection)
    sessions, activity = MongoSessionRepository(sessions_collection), MongoSessionActivity(sessions_collection)
    now = datetime.now(UTC)   # mongomock enforces the sessions TTL index against the wall clock

    user = users.create(NewUser("asha@example.com", "Asha", "IIT", "hash"), now)
    sessions.create(Session(id="s1", user_id=user.id, created_at=now, last_seen_at=now,
                            expires_at=now + timedelta(days=1)))

    assert [u.id for u in search.search("ash", after=None, limit=10)] == [user.id]
    assert search.count(UserStatus.ACTIVE) == 1
    assert activity.count_active(now) == 1
    assert activity.activity_for_users([user.id], now)[user.id][0] == 1
    assert [s.id for s in activity.list_for_user(user.id)] == ["s1"]
    assert sessions.delete_for_user(user.id) == ["s1"]
    assert activity.count_active(now) == 0
