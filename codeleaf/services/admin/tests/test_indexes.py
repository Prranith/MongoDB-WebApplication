"""Admin indexes are created once by Module.register, not by adapter constructors."""

from __future__ import annotations

import mongomock

from codeleaf.services.admin.infrastructure.mongo_store import MongoAuditLog, MongoSessionStore
from codeleaf.services.admin.tests.fakes import console


def test_register_prepares_session_and_audit_indexes() -> None:
    db = console().mongo.database("codeleaf_admin")

    assert "expiresAt_ttl" in db["sessions"].index_information()
    assert "createdAt_ttl" in db["audit_events"].index_information()


def test_building_the_adapters_does_no_database_work() -> None:
    db = mongomock.MongoClient()["codeleaf_admin"]
    MongoSessionStore(db)
    MongoAuditLog(db)
    assert db.list_collection_names() == []
