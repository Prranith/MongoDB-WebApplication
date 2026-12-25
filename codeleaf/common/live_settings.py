"""Operator-editable settings shared by every instance.

A settings document lives in MongoDB and each instance caches it briefly, so
an administrator's change reaches every serverless instance within
``refresh_seconds`` without a redeploy.

Readers always receive a private deep copy of the cached document, so a
caller that edits what it read (to build an update, say) can never change
what other callers or threads see before the change is persisted.
"""

from __future__ import annotations

import copy
import threading
from typing import Any

from pymongo.collection import Collection

from codeleaf.common.clock import Clock, SystemClock


class LiveSettings:
    def __init__(self, collection: Collection, doc_id: str, *, refresh_seconds: float = 10.0,
                 clock: Clock | None = None) -> None:
        self._collection = collection
        self._doc_id = doc_id
        self._refresh = refresh_seconds
        self._clock = clock or SystemClock()
        self._cached: dict[str, Any] = {}
        self._loaded_at = float("-inf")
        self._lock = threading.Lock()

    def overrides(self) -> dict[str, Any]:
        """The stored overrides (fields set by an operator), as a private deep copy."""
        now = self._clock.monotonic()
        with self._lock:
            if now - self._loaded_at >= self._refresh:
                try:
                    doc = self._collection.find_one({"_id": self._doc_id}) or {}
                except Exception:  # noqa: BLE001 - keep the last known values
                    doc = None
                if doc is not None:
                    self._cached = {k: v for k, v in doc.items() if k != "_id"}
                self._loaded_at = now
            return copy.deepcopy(self._cached)

    def update(self, changes: dict[str, Any], *, actor: str = "") -> dict[str, Any]:
        """Apply changes; a value of ``None`` removes the override."""
        set_fields = {k: v for k, v in changes.items() if v is not None}
        unset_fields = {k: "" for k, v in changes.items() if v is None}
        update: dict[str, Any] = {"$set": {**set_fields, "updatedBy": actor, "updatedAt": self._clock.now()}}
        if unset_fields:
            update["$unset"] = unset_fields
        self._collection.update_one({"_id": self._doc_id}, update, upsert=True)
        with self._lock:
            self._loaded_at = float("-inf")
        return self.overrides()

