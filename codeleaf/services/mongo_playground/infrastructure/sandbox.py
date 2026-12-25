"""A fresh in-memory mongomock database per query, so writes never leak between users."""

from __future__ import annotations

import copy
from typing import Any, Mapping, Sequence

import mongomock
from pymongo.errors import PyMongoError

from codeleaf.services.mongo_playground.application.ports import SandboxCollection


class MongomockSandbox:
    query_errors: tuple[type[BaseException], ...] = (PyMongoError,)

    def __init__(self, database: Any) -> None:
        self._database = database

    def collection(self, name: str) -> SandboxCollection:
        return self._database[name]


class MongomockSandboxFactory:
    DATABASE = "playground"

    def create(self, collections: Mapping[str, Sequence[Mapping[str, Any]]]) -> MongomockSandbox:
        database = mongomock.MongoClient(tz_aware=True)[self.DATABASE]
        for name, documents in collections.items():
            copies = [copy.deepcopy(dict(doc)) for doc in documents]
            if copies:
                database[name].insert_many(copies)
            else:
                database.create_collection(name)
        return MongomockSandbox(database)
