"""MongoDB connection provider.

Each service owns its data and uses its own database (database-per-service),
obtained with ``mongo.database("<name>")``. No service reads another service's
database; cross-service data goes through contracts.

Databases can be spread over several clusters (``routes``: database name ->
connection string, from ``codeleaf/app/placement.py``). A database without a
route lives on the default cluster (``MONGO_URI``). Each cluster gets one
client, opened on first use, so an instance only connects to the clusters its
requests touch.

Without ``MONGO_URI`` (development and tests only, production refuses to
start) every service shares one in-memory ``mongomock`` client, so the app
behaves like a single cluster, and routes are ignored.

Shared persistence policies live here too, so every store applies them the
same way: :func:`unacknowledged` for fire-and-forget writes,
:class:`LazyIndexes` (a thread-safe once-guard) for indexes created on first
use instead of at start-up, and :class:`Outage` for stores the platform can
do without while their cluster is out of reach.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from typing import Any

from pymongo import ASCENDING, WriteConcern
from pymongo.collection import Collection
from pymongo.database import Database
from pymongo.errors import OperationFailure, PyMongoError, ServerSelectionTimeoutError

from codeleaf.common.clock import Clock, SystemClock
from codeleaf.common.logging import get_logger

log = get_logger(__name__)


class MongoProvider:
    def __init__(self, uri: str = "", *, client: Any | None = None,
                 routes: Mapping[str, str] | None = None) -> None:
        self._uri = uri
        self._routes = {name: target for name, target in (routes or {}).items() if target and target != uri}
        self._clients: dict[str, Any] = {} if client is None else {uri: client}
        self._lock = threading.Lock()

    @property
    def is_memory(self) -> bool:
        return not self._uri

    @property
    def client(self) -> Any:
        """The default cluster's client."""
        return self._client_for(self._uri)

    def database(self, name: str) -> Database:
        return self._client_for(self.uri_of(name))[name]

    def uri_of(self, name: str) -> str:
        """The connection string of the cluster that holds database ``name``."""
        return self._uri if self.is_memory else self._routes.get(name, self._uri)

    def clusters(self) -> list[tuple[str, Any]]:
        """(label, client) of every cluster in use: ``default`` first, then each routed one, named
        after the databases it holds. Opens the clients."""
        if self.is_memory:
            return [("default", self.client)]
        targets: dict[str, list[str]] = {}
        for name, target in sorted(self._routes.items()):
            targets.setdefault(target, []).append(name)
        return [("default", self.client)] + [("+".join(names), self._client_for(target))
                                             for target, names in targets.items()]

    def owns(self, client: Any, name: str) -> bool:
        """Whether ``name`` lives on the cluster of this client (a stale copy elsewhere does not count)."""
        return self._client_for(self.uri_of(name)) is client

    def ping(self) -> bool:
        """True when every cluster in use answers."""
        try:
            for _, client in self.clusters():
                client.admin.command("ping")
            return True
        except Exception:  # noqa: BLE001 - health probe
            return False

    def _client_for(self, uri: str) -> Any:
        client = self._clients.get(uri)
        if client is None:
            with self._lock:
                client = self._clients.get(uri)
                if client is None:
                    client = self._clients[uri] = self._connect(uri)
        return client

    @staticmethod
    def _connect(uri: str) -> Any:
        if not uri:
            import mongomock

            log.warning("mongo_in_memory", reason="MONGO_URI is not set")
            return mongomock.MongoClient(tz_aware=True)
        from pymongo import MongoClient

        return MongoClient(
            uri,
            tz_aware=True,
            appname="codeleaf",
            serverSelectionTimeoutMS=5000,
            connectTimeoutMS=5000,
            retryWrites=True,
            maxPoolSize=20,
            # Serverless instances sit idle between bursts: hand idle connections back so the
            # free tier's per-cluster connection limit is spent on instances that are busy.
            maxIdleTimeMS=60_000,
        )


def ensure_ttl_index(collection: Collection, field: str = "expireAt") -> None:
    """Documents are removed once ``field`` (a datetime) is in the past."""
    ensure_index(collection, [(field, ASCENDING)], name=f"{field}_ttl", expireAfterSeconds=0)


def ensure_index(collection: Collection, keys: list[tuple[str, int]], **options: Any) -> None:
    try:
        collection.create_index(keys, **options)
    except OperationFailure as exc:  # an equivalent index with other options exists
        log.warning("index_not_created", collection=collection.name, index=options.get("name"), error=str(exc))


IndexSpec = tuple[list[tuple[str, int]], dict[str, Any]]


def is_memory_collection(collection: Collection) -> bool:
    """True for an in-memory ``mongomock`` collection (development and tests)."""
    return type(collection).__module__.startswith("mongomock")


def unacknowledged(collection: Collection) -> Collection:
    """The collection with fire-and-forget writes (``w=0``).

    mongomock ignores write concerns, so its collections are returned as they are.
    """
    if is_memory_collection(collection):
        return collection
    return collection.with_options(write_concern=WriteConcern(w=0))


class LazyIndexes:
    """Creates a collection's indexes once, on first use (thread-safe once-guard).

    Stores whose constructor must not touch the database (serverless cold
    starts) call :meth:`ensure` before their first write. A failure is raised
    and the next write tries again.
    """

    def __init__(self, collection: Collection, *, ttl: bool = False, indexes: Sequence[IndexSpec] = ()) -> None:
        self._collection = collection
        self._ttl = ttl
        self._indexes = tuple(indexes)
        self._done = False
        self._failed_at = float("-inf")
        self._lock = threading.Lock()

    @property
    def done(self) -> bool:
        return self._done

    def ensure(self) -> None:
        if self._done:
            return
        asked = time.monotonic()
        with self._lock:
            if self._done or asked <= self._failed_at:   # tried while this caller waited: never queue up timeouts
                return
            try:
                if self._ttl:
                    ensure_ttl_index(self._collection)
                for keys, options in self._indexes:
                    ensure_index(self._collection, keys, **options)
            except PyMongoError:
                self._failed_at = time.monotonic()
                raise
            self._done = True


class Outage:
    """Whether a cluster is out of reach, so stores the platform can do without are not waited for each time.

    A call to an unreachable cluster costs the driver's whole server selection
    timeout (5 s). Stores run their calls inside :meth:`watch`; after one such
    timeout :meth:`skip` tells callers to go on without the store. Every
    ``RETRY_SECONDS`` one of them tries it again. One object serves all stores
    of a cluster. Other failures (a full cluster, a dropped connection) answer
    at once and pause nothing.
    """

    RETRY_SECONDS = 30.0

    def __init__(self, clock: Clock | None = None) -> None:
        self._clock = clock or SystemClock()
        self._retry_at: float | None = None   # None: reachable, as far as this process knows
        self._lock = threading.Lock()

    def skip(self) -> bool:
        """True while the store should not be used. A caller told False during an outage is the one that tries it."""
        if self._retry_at is None:
            return False
        now = self._clock.monotonic()
        with self._lock:
            if self._retry_at is None:
                return False
            if now < self._retry_at:
                return True
            self._retry_at = now + self.RETRY_SECONDS
            return False

    @contextmanager
    def watch(self) -> Iterator[None]:
        try:
            yield
        except ServerSelectionTimeoutError:
            with self._lock:
                started = self._retry_at is None
                self._retry_at = self._clock.monotonic() + self.RETRY_SECONDS
            if started:
                log.warning("cluster_unreachable", retry_seconds=self.RETRY_SECONDS)
            raise
        except OperationFailure:   # it answered
            self._retry_at = None
            raise
        self._retry_at = None
