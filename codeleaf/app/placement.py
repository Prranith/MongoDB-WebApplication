"""Which MongoDB cluster holds each service's database (HLD: docs/architecture.md, "Data placement").

Every service owns one database (database-per-service), so databases can live
on different clusters without any code change in the services: the platform's
``MongoProvider`` hands each service a database on the cluster this table names.

A cluster takes one workload, so a burst in one (300 students in an exam) does
not use up another's connections or throughput:

* ``MONGO_URI``            default cluster: accounts and sessions, admin, meetings,
                           notifications, room numbers, and every database not listed below
* ``MONGO_URI_EXAM``       the exam itself: rooms, participants, submissions, proctoring, media
* ``MONGO_URI_JOBS``       the run and grading queue (claims, leases, polls)
* ``MONGO_URI_PLATFORM``   what every request writes: request log, rate limits, idempotency keys,
                           instance heartbeats, live settings; plus the visitor counters

A cluster variable that is unset (or equal to ``MONGO_URI``) keeps its
databases on the default cluster, so one cluster still runs everything.
Database names follow the services' own ``*_DB_NAME`` variables.
"""

from __future__ import annotations

from codeleaf.common.config import Env

PLATFORM_DB = "codeleaf_platform"

#: Cluster variable -> the databases it holds, as (variable naming the database, default name).
PLACEMENT: tuple[tuple[str, tuple[tuple[str | None, str], ...]], ...] = (
    ("MONGO_URI_EXAM", (("EXAM_DB_NAME", "codeleaf_exam"), ("PROCTORING_DB_NAME", "codeleaf_proctoring"),
                        ("MEDIA_DB_NAME", "codeleaf_media"))),
    ("MONGO_URI_JOBS", (("JOBS_DB_NAME", "codeleaf_jobs"),)),
    ("MONGO_URI_PLATFORM", ((None, PLATFORM_DB), ("ANALYTICS_DB_NAME", "codeleaf_analytics"))),
)
CLUSTER_VARIABLES = tuple(variable for variable, _ in PLACEMENT)


def database_routes(env: Env) -> dict[str, str]:
    """Database name -> connection string, for every database placed on a cluster of its own."""
    routes: dict[str, str] = {}
    for variable, databases in PLACEMENT:
        uri = env.str(variable)
        if not uri:
            continue
        for name_variable, default in databases:
            name = env.str(name_variable, default=default) if name_variable else default
            routes[name] = uri
    return routes
