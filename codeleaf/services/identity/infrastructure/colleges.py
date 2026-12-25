"""College names: the bundled master list and user additions in Mongo."""

from __future__ import annotations

import threading
from datetime import datetime
from pathlib import Path

from pymongo import ASCENDING
from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError

from codeleaf.common.persistence.mongo import ensure_index

DEFAULT_MASTER_LIST = Path(__file__).resolve().parent / "data" / "colleges.txt"


class FileCollegeSource:
    """One name per line; ``#`` starts a comment line. Read once per instance."""

    def __init__(self, path: Path = DEFAULT_MASTER_LIST) -> None:
        self._path = path
        self._names: list[str] | None = None
        self._lock = threading.Lock()

    def names(self) -> list[str]:
        with self._lock:
            if self._names is None:
                try:
                    lines = self._path.read_text(encoding="utf-8").splitlines()
                except OSError:
                    lines = []
                self._names = [line.strip() for line in lines if line.strip() and not line.startswith("#")]
            return list(self._names)


class MongoCollegeStore:
    """``colleges``: {name (unique), createdAt}."""

    def __init__(self, collection: Collection) -> None:
        self._colleges = collection
        ensure_index(collection, [("name", ASCENDING)], unique=True)

    def names(self) -> list[str]:
        return [str(doc["name"]).strip() for doc in self._colleges.find({}, {"name": 1, "_id": 0})
                if str(doc.get("name") or "").strip()]

    def remember(self, name: str, at: datetime) -> None:
        try:
            self._colleges.update_one({"name": name}, {"$setOnInsert": {"name": name, "createdAt": at}}, upsert=True)
        except DuplicateKeyError:
            pass
