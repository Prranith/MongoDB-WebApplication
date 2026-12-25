"""Indexes are created once by the module's composition root, not by adapter constructors."""

from __future__ import annotations

import mongomock

from codeleaf.services.identity.infrastructure.mongo_records import MongoPendingSignupRepository
from codeleaf.services.identity.tests.support import AUTH_DB, make_harness


def test_register_prepares_the_short_lived_record_indexes() -> None:
    h, _ = make_harness()
    db = h.mongo.database(AUTH_DB)

    assert {"email_1", "expiresAt_1"} <= set(db["pending_signups"].index_information())
    assert {"expiresAt_1", "token_hash", "email"} <= set(db["password_resets"].index_information())
    assert {"expireAt_ttl", "created_desc", "user_created"} <= set(db["auth_events"].index_information())


def test_building_an_adapter_does_no_database_work() -> None:
    collection = mongomock.MongoClient()["db"]["pending_signups"]
    MongoPendingSignupRepository(collection)
    assert set(collection.index_information()) <= {"_id_"}
