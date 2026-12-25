"""The notification log's indexes are created by Module.register, not by the adapter."""

from __future__ import annotations

import mongomock

from codeleaf.services.notification.infrastructure.mongo_log import MongoNotificationLog
from codeleaf.services.notification.tests.support import make_harness


def test_register_prepares_the_log_indexes() -> None:
    h, _ = make_harness()
    indexes = h.mongo.database("codeleaf_notification")["notification_log"].index_information()
    assert {"expireAt_ttl", "room"} <= set(indexes)


def test_building_the_adapter_does_no_database_work() -> None:
    collection = mongomock.MongoClient()["db"]["notification_log"]
    MongoNotificationLog(collection)
    assert set(collection.index_information()) <= {"_id_"}
