"""MongoDB connection provider.

Each service owns its data and uses its own database (database-per-service),
obtained with ``mongo.database("<name>")``. No service reads another service's
database; cross-service data goes through contracts.

Without ``MONGO_URI`` (development and tests only, production refuses to
start) every service shares one in-memory ``mongomock`` client, so the app
behaves like a single cluster.

Shared persistence policies live here too, so every store applies them the
same way: :func:`unacknowledged` for fire-and-forget writes and
:class:`LazyIndexes` (a thread-safe once-guard) for indexes created on first
use instead of at start-up.
"""

from __future__ import annotations

import threading
from collections.abc import Sequence
from typing import Any

from pymongo import ASCENDING, WriteConcern
from pymongo.collection import Collection
from pymongo.database import Database
from pymongo.errors import OperationFailure

from codeleaf.common.logging import get_logger

log = get_logger(__name__)


class MongoProvider:
    def __init__(self, uri: str = "", *, client: Any | None = None) -> None:
        self._uri = uri
        self._client = client
        self._lock = threading.Lock()

    @property
    def is_memory(self) -> bool:
        return not self._uri

    @property
    def client(self) -> Any:
        if self._client is None:
            with self._lock:
                if self._client is None:
                    self._client = self._connect()
        return self._client

    def database(self, name: str) -> Database:
        return self.client[name]

    def ping(self) -> bool:
        try:
            self.client.admin.command("ping")
            return True
        except Exception:  # noqa: BLE001 - health probe
            return False

    def _connect(self) -> Any:
        if not self._uri:
            import mongomock

            log.warning("mongo_in_memory", reason="MONGO_URI is not set")
            return mongomock.MongoClient(tz_aware=True)
        from pymongo import MongoClient

        return MongoClient(
            self._uri,
            tz_aware=True,
            appname="codeleaf",
            serverSelectionTimeoutMS=5000,
            connectTimeoutMS=5000,
            retryWrites=True,
            maxPoolSize=20,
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
    starts) call :meth:`ensure` before their first write.
    """

    def __init__(self, collection: Collection, *, ttl: bool = False, indexes: Sequence[IndexSpec] = ()) -> None:
        self._collection = collection
        self._ttl = ttl
        self._indexes = tuple(indexes)
        self._done = False
        self._lock = threading.Lock()

    @property
    def done(self) -> bool:
        return self._done

    def ensure(self) -> None:
        if self._done:
            return
        with self._lock:
            if self._done:
                return
            if self._ttl:
                ensure_ttl_index(self._collection)
            for keys, options in self._indexes:
                ensure_index(self._collection, keys, **options)
            self._done = True
