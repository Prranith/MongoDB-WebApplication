"""Analytics wiring: indexes from the composition root, and the background executor adapter."""

from __future__ import annotations

import threading

import mongomock

from codeleaf.app.testing import Harness
from codeleaf.services.analytics.infrastructure.background import BackgroundRunner
from codeleaf.services.analytics.infrastructure.mongo_store import MongoAnalyticsStore


def test_register_prepares_the_visitor_indexes() -> None:
    harness = Harness(services=["analytics"])
    indexes = harness.mongo.database("codeleaf_analytics")["visitors"].index_information()
    assert {"expireAt_ttl", "last_seen"} <= set(indexes)


def test_building_the_store_does_no_database_work() -> None:
    db = mongomock.MongoClient()["codeleaf_analytics"]
    MongoAnalyticsStore(db)
    assert db.list_collection_names() == []


def test_background_runner_runs_work_off_thread_and_survives_failures() -> None:
    runner, done = BackgroundRunner(workers=1), threading.Event()
    names: list[str] = []

    def boom() -> None:
        raise RuntimeError("store down")

    def work() -> None:
        names.append(threading.current_thread().name)
        done.set()

    runner(boom)
    runner(work)

    assert done.wait(5)
    assert names[0].startswith("analytics")
