"""How each database cluster is doing and how full it is."""

from __future__ import annotations

from typing import Any

import pymongo

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.common.persistence.mongo import MongoProvider

log = get_logger(__name__)

#: What a free Atlas cluster may hold. It counts documents and indexes uncompressed, in every database.
FREE_LIMIT_BYTES = 512 * 1024 * 1024
TIMEOUT_SECONDS = 4.0


class MongoClusterProbe:
    SYSTEM = frozenset({"admin", "local", "config"})

    def __init__(self, mongo: MongoProvider, clock: Clock, *, limit_bytes: int = FREE_LIMIT_BYTES) -> None:
        self._mongo = mongo
        self._clock = clock
        self._limit = limit_bytes

    def clusters(self) -> list[dict[str, Any]]:
        return [self._cluster(label, client) for label, client in self._mongo.clusters()]

    def _cluster(self, label: str, client: Any) -> dict[str, Any]:
        report: dict[str, Any] = {"name": label, "status": "down", "pingMs": None, "databases": [],
                                  "usedBytes": None, "limitBytes": self._limit, "usedPercent": None,
                                  "measuredAt": self._clock.now()}
        if self._mongo.is_memory:
            return {**report, "status": "memory", "limitBytes": None}
        try:
            with pymongo.timeout(TIMEOUT_SECONDS):
                started = self._clock.monotonic()
                client.admin.command("ping")
                report["pingMs"] = round((self._clock.monotonic() - started) * 1000, 1)
                report["status"] = "healthy"
                report["databases"] = [self._database(client, name) for name in sorted(client.list_database_names())
                                       if name not in self.SYSTEM]
        except Exception:  # noqa: BLE001 - one cluster in trouble must not hide the others
            log.warning("admin_cluster_probe_failed", cluster=label, exc_info=True)
            return report
        used = sum(d["bytes"] for d in report["databases"])
        return {**report, "usedBytes": used, "usedPercent": round(used / self._limit * 100, 1)}

    def _database(self, client: Any, name: str) -> dict[str, Any]:
        stats = client[name].command("dbStats")
        return {"name": name, "bytes": int(stats.get("dataSize") or 0) + int(stats.get("indexSize") or 0),
                "documents": int(stats.get("objects") or 0),
                # A database this deployment does not use still counts towards the limit.
                "inUse": self._mongo.owns(client, name)}
