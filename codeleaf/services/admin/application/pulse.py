"""The console's status board, polled every few seconds.

Every part is read at most once per its own interval on an instance however
many consoles are open, and a part that cannot be read is None instead of
failing the others.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any

from codeleaf.common.cache import TTLCache
from codeleaf.common.clock import Clock
from codeleaf.services.admin.application.best_effort import best_effort
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.people import AccountNames
from codeleaf.services.admin.application.ports import ClusterProbe, ProcessStats, RequestHistory
from codeleaf.services.admin.domain.timeline import parse_moment

#: The backend projects of a split deployment (see docs/architecture.md); on one host there is only "app".
PROJECTS = ("core", "exam", "engine", "collab")
WINDOW_SECONDS = 300
LIVE_ROWS = 20
#: An instance that stopped sending heartbeats this long ago is not counted as running.
FRESH_SECONDS = 90.0


class PulseBoard:
    LIVE_SECONDS = 4.0
    TRAFFIC_SECONDS = 10.0
    CLUSTER_SECONDS = 60.0

    def __init__(self, collaborators: Collaborators, requests: RequestHistory, clusters: ClusterProbe,
                 clock: Clock, names: AccountNames, process: ProcessStats | None = None) -> None:
        self._c = collaborators
        self._requests = requests
        self._clusters = clusters
        self._clock = clock
        self._names = names
        self._process = process
        self._fast: TTLCache[dict[str, Any]] = TTLCache(self.LIVE_SECONDS, max_entries=8, clock=clock)
        self._traffic: TTLCache[dict[str, Any]] = TTLCache(self.TRAFFIC_SECONDS, max_entries=2, clock=clock)
        self._slow: TTLCache[dict[str, Any]] = TTLCache(self.CLUSTER_SECONDS, max_entries=2, clock=clock)

    def read(self) -> dict[str, Any]:
        return {
            "projects": self._part(self._fast, "projects", self._projects),
            "clusters": self._part(self._slow, "clusters", self._clusters.clusters),
            "exams": self._part(self._fast, "exams", self._live_exams),
            "meetings": self._part(self._fast, "meetings", self._open_meetings),
            "traffic": self._part(self._traffic, "traffic", self._error_rate),
            "queue": self._part(self._fast, "queue", self._queue),
            "platform": self._part(self._fast, "platform", self._switches),
            "asOf": self._clock.now(),
        }

    def _part(self, cache: TTLCache[dict[str, Any]], name: str, load: Callable[[], Any]) -> Any:
        return cache.get_or_load(name, lambda: {"value": best_effort(load, None, section=name)})["value"]

    def _projects(self) -> list[dict[str, Any]] | None:
        return by_project(self._process.instances(), self._clock.now()) if self._process else None

    def _live_exams(self) -> dict[str, Any] | None:
        exams = self._c.exams.get()
        if exams is None:
            return None
        rows = exams.list_exams(status="live", limit=LIVE_ROWS)
        keep = ("roomId", "title", "mentorId", "startedAt", "timed", "durationMinutes", "participantCount")
        return {"counts": exams.stats(), "live": self._names.attach(
            ({k: r.get(k) for k in keep} for r in rows), id_of=lambda room: room["mentorId"] or "", key="mentor")}

    def _open_meetings(self) -> dict[str, Any] | None:
        meetings = self._c.meetings.get()
        if meetings is None:
            return None
        rows = meetings.list_meetings(status="open", limit=LIVE_ROWS)
        keep = ("roomId", "title", "ownerAccountId", "participantCount", "createdAt", "activeAt")
        return {"counts": meetings.stats(), "open": self._names.attach(
            ({k: r.get(k) for k in keep} for r in rows), id_of=lambda room: room["ownerAccountId"] or "", key="owner")}

    def _error_rate(self) -> dict[str, Any]:
        s = self._requests.summary(WINDOW_SECONDS)
        total = int(s.get("requests") or 0)
        return {"windowSeconds": WINDOW_SECONDS, "requests": total,
                "requestsPerMinute": s.get("requestsPerMinute", 0),
                "failurePercent": s.get("errorRate", 0.0),
                "serverErrors": s.get("serverErrors", 0),
                "serverErrorPercent": round(int(s.get("serverErrors") or 0) / total * 100, 2) if total else 0.0,
                "rateLimited": s.get("rateLimited", 0), "p95Ms": s.get("p95Ms")}

    def _queue(self) -> dict[str, Any] | None:
        jobs = self._c.jobs.get()
        if jobs is None:
            return None
        s = jobs.stats(WINDOW_SECONDS)
        return {k: s.get(k) for k in ("enabled", "slots", "running", "queued", "avgWaitMs", "avgRunMs",
                                      "oldestWaitingSeconds", "failures", "finishedInWindow", "windowSeconds")}

    def _switches(self) -> dict[str, Any] | None:
        controls = self._c.platform.get()
        if controls is None:
            return None
        view = controls.overview()
        announcement = view["announcement"]
        return {"maintenance": view["maintenance"]["enabled"],
                "disabledFeatures": [f["key"] for f in view["features"] if not f["effective"]],
                "announcement": announcement if announcement and announcement["state"] == "active" else None}


def by_project(instances: Iterable[Mapping[str, Any]], now: Any) -> list[dict[str, Any]]:
    """Instances grouped by the project in front of their id ("exam:host:pid"); without one, "app".

    In a split deployment every project is listed: one with no running instance is "idle", which is
    normal for functions nobody is calling.
    """
    groups: dict[str, list[Mapping[str, Any]]] = {}
    for row in instances:
        parts = str(row.get("instance") or "").split(":")
        groups.setdefault(parts[0] if len(parts) > 2 else "app", []).append(row)
    if set(groups) & set(PROJECTS):
        groups = {**{name: groups.get(name, []) for name in PROJECTS}, **groups}
    return [_project(name, rows, now) for name, rows in groups.items()]


def _project(name: str, rows: Sequence[Mapping[str, Any]], now: Any) -> dict[str, Any]:
    seen = [m for m in (parse_moment(r.get("lastSeen")) for r in rows) if m]
    running = [r for r in rows
               if (at := parse_moment(r.get("lastSeen"))) and (now - at).total_seconds() < FRESH_SECONDS]
    served = sum(int(r.get("requestsServed") or 0) for r in rows)
    errors = sum(int(r.get("serverErrorsServed") or 0) for r in rows)
    weighted = sum(float(r.get("avgMs") or 0) * int(r.get("requestsServed") or 0) for r in rows)
    # Failing now, not at some time since it started.
    recent = sum(int(r.get("recentRequests") or 0) for r in running)
    failing = sum(int(r.get("recentServerErrors") or 0) for r in running)
    percent = round(failing / recent * 100, 2) if recent else 0.0
    status = "idle" if not running else "degraded" if recent >= 20 and percent >= 5 else "healthy"
    memory = [int(r["rssBytes"]) for r in running if r.get("rssBytes")]
    return {"project": name, "status": status, "instances": len(running), "regions": sorted(
                {str(r.get("region")) for r in running if r.get("region")}),
            "requestsServed": served, "serverErrors": errors, "serverErrorPercent": percent,
            "avgMs": round(weighted / served, 1) if served else None,
            "maxMemoryBytes": max(memory, default=None),
            "maxCpuPercent": max((float(r["cpuPercent"]) for r in running if r.get("cpuPercent") is not None),
                                 default=None),
            "lastSeenAt": max(seen, default=None)}
