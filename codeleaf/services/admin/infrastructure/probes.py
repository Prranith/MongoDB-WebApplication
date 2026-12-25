"""Read-only probes for the system-status page: database and deployment."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import httpx

from codeleaf.common.cache import TTLCache
from codeleaf.common.clock import Clock, iso
from codeleaf.common.logging import get_logger
from codeleaf.common.persistence.mongo import MongoProvider
from codeleaf.services.admin.config import DeploymentConfig

log = get_logger(__name__)


class MongoDatabaseProbe:
    def __init__(self, mongo: MongoProvider, clock: Clock) -> None:
        self._mongo = mongo
        self._clock = clock

    def check(self) -> dict[str, Any]:
        if self._mongo.is_memory:
            return {"status": "memory", "pingMs": None, "detail": "MONGO_URI is not set; data is in memory"}
        started = self._clock.monotonic()
        healthy = self._mongo.ping()
        elapsed = round((self._clock.monotonic() - started) * 1000, 1)
        return {"status": "healthy" if healthy else "down", "pingMs": elapsed if healthy else None}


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
