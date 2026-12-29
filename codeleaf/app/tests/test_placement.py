"""Data placement: each database reaches the cluster the table names, and only that one."""

from __future__ import annotations

from typing import Any

import mongomock

from codeleaf.app.placement import CLUSTER_VARIABLES, PLACEMENT, PLATFORM_DB, database_routes
from codeleaf.app.factory import create_app, create_platform
from codeleaf.common.config import AppSettings, Env
from codeleaf.common.persistence.mongo import MongoProvider

DEFAULT, EXAM, JOBS, PLATFORM = (f"mongodb+srv://u:p@{name}.example.net/" for name in
                                 ("default", "exam", "jobs", "platform"))


class FakeClients(MongoProvider):
    """A provider whose clusters are separate in-memory clients, one per connection string."""

    opened: list[str]

    def __init__(self, uri: str, routes: dict[str, str]) -> None:
        super().__init__(uri, routes=routes)
        self.opened = []

    def _connect(self, uri: str) -> Any:  # type: ignore[override]
        self.opened.append(uri)
        return mongomock.MongoClient(tz_aware=True)


def test_each_cluster_variable_places_its_databases() -> None:
    routes = database_routes(Env({"MONGO_URI_EXAM": EXAM, "MONGO_URI_JOBS": JOBS, "MONGO_URI_PLATFORM": PLATFORM}))

    assert routes == {"codeleaf_exam": EXAM, "codeleaf_proctoring": EXAM, "codeleaf_media": EXAM,
                      "codeleaf_jobs": JOBS, PLATFORM_DB: PLATFORM, "codeleaf_analytics": PLATFORM}


def test_unset_clusters_keep_everything_on_the_default_one() -> None:
    assert database_routes(Env({})) == {}
    assert database_routes(Env({"MONGO_URI_JOBS": JOBS})) == {"codeleaf_jobs": JOBS}


def test_renamed_databases_follow_the_services_own_variables() -> None:
    routes = database_routes(Env({"MONGO_URI_EXAM": EXAM, "EXAM_DB_NAME": "exam_v2"}))

    assert routes["exam_v2"] == EXAM and "codeleaf_exam" not in routes


def test_databases_reach_their_cluster_and_clients_open_on_first_use() -> None:
    provider = FakeClients(DEFAULT, database_routes(Env({"MONGO_URI_EXAM": EXAM, "MONGO_URI_JOBS": JOBS})))

    provider.database("codeleaf_auth")["users"].insert_one({"_id": "u1"})
    assert provider.opened == [DEFAULT]  # nothing else was needed yet
    provider.database("codeleaf_exam")["rooms"].insert_one({"_id": "r1"})
    provider.database("codeleaf_proctoring")["ledgers"].insert_one({"_id": "l1"})
    provider.database("codeleaf_jobs")["jobs"].insert_one({"_id": "j1"})

    assert provider.opened == [DEFAULT, EXAM, JOBS]  # one client per cluster, not per database
    default, exam = provider.client, provider.database("codeleaf_exam").client
    assert default["codeleaf_exam"]["rooms"].count_documents({}) == 0  # the exam is not on the default cluster
    assert exam["codeleaf_exam"]["rooms"].count_documents({}) == 1
    assert exam is provider.database("codeleaf_media").client
    assert provider.owns(exam, "codeleaf_exam") and not provider.owns(default, "codeleaf_exam")
    assert provider.owns(default, "sample_mflix")  # anything unlisted belongs to the default cluster


def test_clusters_are_labelled_by_what_they_hold_and_ping_checks_them_all() -> None:
    provider = FakeClients(DEFAULT, database_routes(Env({"MONGO_URI_JOBS": JOBS, "MONGO_URI_PLATFORM": PLATFORM})))

    labels = [label for label, _ in provider.clusters()]
    assert labels == ["default", "codeleaf_analytics+codeleaf_platform", "codeleaf_jobs"]
    assert provider.ping()


def test_a_route_equal_to_the_default_cluster_is_no_separate_cluster() -> None:
    provider = FakeClients(DEFAULT, {"codeleaf_jobs": DEFAULT})

    assert provider.database("codeleaf_jobs").client is provider.client
    assert [label for label, _ in provider.clusters()] == ["default"]


def test_without_a_connection_string_everything_shares_one_in_memory_client() -> None:
    provider = MongoProvider("", routes={"codeleaf_jobs": JOBS})

    assert provider.is_memory
    assert provider.database("codeleaf_jobs").client is provider.client


def test_an_instance_starts_and_answers_while_the_platform_cluster_is_unreachable() -> None:
    from fastapi.testclient import TestClient
    from pymongo import MongoClient

    class PlatformDown(MongoProvider):
        memory = mongomock.MongoClient(tz_aware=True)
        down = MongoClient("mongodb://127.0.0.1:9", serverSelectionTimeoutMS=50, connect=False)

        def database(self, name: str) -> Any:
            return (self.down if name in (PLATFORM_DB, "codeleaf_analytics") else self.memory)[name]

    settings = AppSettings(environment="test", secret_key="x" * 32, prewarm_runtimes=False, log_level="CRITICAL")
    platform = create_platform(settings, env=Env({}), mongo=PlatformDown(client=PlatformDown.memory))
    client = TestClient(create_app(platform=platform))
    assert client.get("/api/v1/colleges").status_code == 200
    assert platform.outage.skip()   # found out once; nothing waits for the cluster again until it is time to retry
    refused = client.post("/api/v1/auth/sessions", json={"email": "a@example.com", "password": "Wrong-Pass-1!"},
                          headers={"Idempotency-Key": "k"})
    assert (refused.status_code, refused.json()["error"]["code"]) == (503, "SERVICE_UNAVAILABLE")


def test_every_placed_database_is_one_a_service_really_uses() -> None:
    """A typo in the table would silently leave a database on the default cluster."""

    class Recording(MongoProvider):
        def __init__(self) -> None:
            super().__init__(client=mongomock.MongoClient(tz_aware=True))
            self.used: set[str] = set()

        def database(self, name: str):
            self.used.add(name)
            return super().database(name)

    mongo = Recording()
    settings = AppSettings(environment="test", secret_key="test-secret", rate_limits_enabled=False,
                           prewarm_runtimes=False, log_level="WARNING")
    create_platform(settings, services=None, env=Env({}), mongo=mongo)  # registering opens every database
    placed = {default for _, databases in PLACEMENT for _, default in databases}
    assert placed <= mongo.used, placed - mongo.used
    assert len(CLUSTER_VARIABLES) == 3
