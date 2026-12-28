"""Read-only probes for the system-status page: database and deployment."""

from __future__ import annotations

import os
import shutil
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from codeleaf.common.cache import TTLCache, cache_stats
from codeleaf.common.clock import Clock, iso
from codeleaf.common.logging import get_logger
from codeleaf.common.persistence.mongo import MongoProvider
from codeleaf.services.admin.config import DeploymentConfig

log = get_logger(__name__)


class MongoDatabaseProbe:
    """Ping, server version, ``serverStatus`` (when the tier permits it), per-database and
    per-collection sizes, and the pool size. Every part is best effort."""

    SKIP_DATABASES = frozenset({"admin", "local", "config"})
    COLLECTION_FIELDS = {"count": "count", "size": "size", "storageSize": "storageSize", "indexes": "nindexes",
                         "indexSize": "totalIndexSize", "avgObjSize": "avgObjSize"}
    DATABASE_FIELDS = ("collections", "objects", "dataSize", "storageSize", "indexes", "indexSize", "avgObjSize")

    def __init__(self, mongo: MongoProvider, clock: Clock) -> None:
        self._mongo = mongo
        self._clock = clock

    def check(self) -> dict[str, Any]:
        started = self._clock.monotonic()
        healthy = self._mongo.ping()
        elapsed = round((self._clock.monotonic() - started) * 1000, 1)
        if self._mongo.is_memory:
            report: dict[str, Any] = {"status": "memory", "pingMs": elapsed,
                                      "detail": "MONGO_URI is not set; data is in memory"}
        else:
            report = {"status": "healthy" if healthy else "down", "pingMs": elapsed if healthy else None}
        if healthy:
            report.update(self._details())
        return report

    def _details(self) -> dict[str, Any]:
        client = self._mongo.client
        details: dict[str, Any] = {"server": _quietly(lambda: {k: v for k, v in client.server_info().items()
                                                              if k in {"version", "gitVersion",
                                                                       "maxBsonObjectSize"}}, {})}
        status = _quietly(lambda: client.admin.command("serverStatus"), None)
        if isinstance(status, dict) and status.get("connections") is not None:
            details["serverStatus"] = {
                "connections": status.get("connections"), "opcounters": status.get("opcounters"),
                "network": {k: (status.get("network") or {}).get(k) for k in ("bytesIn", "bytesOut", "numRequests")},
                "uptimeSeconds": status.get("uptime"), "mem": status.get("mem")}
        details["databases"] = self._databases()
        pool = _quietly(lambda: client.options.pool_options.max_pool_size, None)
        details["pool"] = {"maxPoolSize": pool if isinstance(pool, int) else None}
        return details

    def _databases(self) -> list[dict[str, Any]]:
        """Every database of every cluster in use, each listed on the cluster that holds it
        (a copy left behind on another cluster, or sample data, is skipped)."""
        found: list[dict[str, Any]] = []
        clusters = _quietly(self._mongo.clusters, []) or []
        for label, client in clusters:
            names = _quietly(client.list_database_names, []) or []
            for name in sorted(names):
                if name in self.SKIP_DATABASES or not self._mongo.owns(client, name):
                    continue
                entry = self._database(client[name])
                if len(clusters) > 1:
                    entry["cluster"] = label
                found.append(entry)
        return found

    def _database(self, db: Any) -> dict[str, Any]:
        stats = _quietly(lambda: db.command("dbStats"), {}) or {}
        entry: dict[str, Any] = {"name": db.name, **{k: stats.get(k) for k in self.DATABASE_FIELDS}}
        collections = []
        for name in sorted(_quietly(db.list_collection_names, []) or []):
            found = _quietly(lambda name=name: db.command("collStats", name), None)
            if isinstance(found, dict) and found:
                collections.append({"name": name, **{k: found.get(v) for k, v in self.COLLECTION_FIELDS.items()}})
            else:
                collections.append({"name": name,
                                    "count": _quietly(lambda name=name: db[name].estimated_document_count(), None)})
        entry["collectionStats"] = collections
        return entry


class RuntimeInfo:
    """What the code runner has on this instance: shipped runtimes, a JDK, QuickJS; and the
    in-process caches. Read from the file system and environment only, never secrets."""

    def __init__(self, runtime_dir: Path | None = None) -> None:
        import codeleaf

        configured = os.getenv("CODELEAF_RUNTIME_DIR", "").strip()
        default = Path(codeleaf.__file__).resolve().parents[1] / "runtimes"
        self._runtime_dir = runtime_dir or (Path(configured) if configured else default)

    def runtimes(self) -> dict[str, Any]:
        folder = self._runtime_dir
        return {"wasmRuntimes": sorted(p.name for p in folder.glob("*") if p.is_dir()) if folder.exists() else [],
                "jdk": os.getenv("CODELEAF_JDK_HOME") or os.getenv("JAVA_HOME") or "",
                "javaOnPath": bool(shutil.which("java")),
                "quickjs": _quietly(lambda: __import__("quickjs") is not None, False)}

    def cache(self) -> dict[str, Any]:
        return {"backend": "MemoryCacheBackend", "scope": "per serverless instance (in-memory)", **cache_stats()}


def _quietly(call: Any, default: Any) -> Any:
    try:
        return call()
    except Exception:  # noqa: BLE001 - a status page section must not fail the page
        return default


class VercelDeploymentInfo:
    """The running deployment from Vercel's system variables, plus recent
    deployments from the Vercel API when a token is configured (cached)."""

    API_URL = "https://api.vercel.com/v6/deployments"
    CACHE_SECONDS = 60.0

    def __init__(self, config: DeploymentConfig, clock: Clock, *, client: httpx.Client | None = None) -> None:
        self._config = config
        self._client = client
        self._cache: TTLCache[list[dict[str, Any]]] = TTLCache(self.CACHE_SECONDS, max_entries=1, clock=clock)

    def describe(self) -> dict[str, Any]:
        c = self._config
        report: dict[str, Any] = {
            "environment": c.environment, "region": c.region, "url": c.url, "deploymentId": c.deployment_id,
            "commit": c.commit, "commitMessage": c.commit_message, "branch": c.branch,
            "apiConfigured": c.api_configured,
        }
        if c.api_configured:
            report["deployments"] = self._cache.get_or_load("deployments", self._fetch)
        return report

    def _fetch(self) -> list[dict[str, Any]]:
        c = self._config
        params: dict[str, Any] = {"projectId": c.vercel_project_id, "limit": 15}
        if c.vercel_team_id:
            params["teamId"] = c.vercel_team_id
        client = self._client or httpx.Client(timeout=5.0)
        try:
            response = client.get(self.API_URL, params=params,
                                  headers={"Authorization": f"Bearer {c.vercel_api_token}"})
            response.raise_for_status()
            rows = response.json().get("deployments", [])
        except (httpx.HTTPError, ValueError, AttributeError):
            log.warning("vercel_deployments_unavailable", exc_info=True)
            return []
        finally:
            if self._client is None:
                client.close()
        return [_deployment(row) for row in rows if isinstance(row, dict)]


def _deployment(row: dict[str, Any]) -> dict[str, Any]:
    meta = row.get("meta") or {}
    created = row.get("created") or 0
    return {
        "url": row.get("url"), "state": row.get("state") or row.get("readyState"), "target": row.get("target"),
        "createdAt": iso(datetime.fromtimestamp(created / 1000, tz=UTC)) if created else None,
        "commit": str(meta.get("githubCommitSha") or "")[:12],
        "message": str(meta.get("githubCommitMessage") or "")[:300],
    }
