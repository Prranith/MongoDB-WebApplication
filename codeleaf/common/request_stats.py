"""Pure summaries of request-log rows: totals, a bucketed timeline, per-route
latency and failure groups. No I/O; :class:`codeleaf.common.telemetry.RequestLog`
feeds these with rows it read from MongoDB.

Rows are dicts with ``at`` (aware datetime), ``status``, ``ms``, ``method``,
``route``, ``subject`` and optionally ``error``. Refusals by an administrator's
switch count as failures, not as server errors.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from codeleaf.common.clock import as_utc, iso

#: Bucket sizes a timeline may use, smallest first.
BUCKET_CHOICES = (10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600)
MAX_BUCKETS = 60


def bucket_for(window_seconds: int, *, max_buckets: int = MAX_BUCKETS) -> int:
    """The smallest bucket (seconds) that splits the window into at most ``max_buckets`` points."""
    for size in BUCKET_CHOICES:
        if window_seconds / size <= max_buckets:
            return size
    return BUCKET_CHOICES[-1]


def percentile(sorted_values: Sequence[float], fraction: float) -> float | None:
    """Nearest-rank percentile of already sorted values; None for none."""
    if not sorted_values:
        return None
    return sorted_values[min(len(sorted_values) - 1, int(len(sorted_values) * fraction))]


def route_name(row: Mapping[str, Any]) -> str:
    return f"{row.get('method', '')} {row.get('route', '?')}".strip()


#: Codes of refusals an administrator asked for. They answer 503, but nothing is wrong with the server.
DELIBERATE_REFUSALS = ("FEATURE_DISABLED",)
#: The same rule for a database query on the recorded error.
REFUSAL_PATTERN = rf"^({'|'.join(DELIBERATE_REFUSALS)})(:|$)"


def is_server_error(status: int, error: Any = "") -> bool:
    """Whether an answer means the server failed; ``error`` is its recorded ``"CODE: message"``."""
    return status >= 500 and str(error or "").split(":", 1)[0] not in DELIBERATE_REFUSALS


def _server_errors(rows: Iterable[Mapping[str, Any]]) -> int:
    return sum(1 for r in rows if is_server_error(_status(r), r.get("error")))


def _aware(moment: Any) -> datetime | None:
    """An aware datetime for a stored ``at``; None for anything that is not a datetime."""
    return as_utc(moment) if isinstance(moment, datetime) else None


def _ms(row: Mapping[str, Any]) -> float:
    try:
        return float(row.get("ms") or 0.0)
    except (TypeError, ValueError):
        return 0.0


def _status(row: Mapping[str, Any]) -> int:
    try:
        return int(row.get("status") or 0)
    except (TypeError, ValueError):
        return 0


def timeline(rows: Iterable[Mapping[str, Any]], *, since: datetime, until: datetime,
             bucket_seconds: int) -> list[dict[str, Any]]:
    """Requests, failures (status >= 400), server errors and latency per bucket.

    Buckets are aligned to multiples of ``bucket_seconds`` since the epoch, so
    successive polls return the same buckets; empty buckets are included.
    """
    size = max(1, int(bucket_seconds))
    first = int(since.timestamp()) // size * size
    last = int(until.timestamp()) // size * size
    buckets: dict[int, list[Mapping[str, Any]]] = {start: [] for start in range(first, last + 1, size)}
    for row in rows:
        at = _aware(row.get("at"))
        if at is None:
            continue
        start = int(at.timestamp()) // size * size
        if start in buckets:
            buckets[start].append(row)
    points = []
    for start, members in buckets.items():
        durations = sorted(_ms(r) for r in members)
        statuses = [_status(r) for r in members]
        points.append({
            "t": iso(datetime.fromtimestamp(start, UTC)),
            "requests": len(members),
            "failures": sum(1 for s in statuses if s >= 400),
            "serverErrors": _server_errors(members),
            "avgMs": round(sum(durations) / len(durations), 1) if durations else None,
            "p95Ms": percentile(durations, 0.95),
        })
    return points


def route_table(rows: Iterable[Mapping[str, Any]], *, limit: int = 40) -> list[dict[str, Any]]:
    """Per ``METHOD route``: count, failures and latency, busiest first."""
    groups: dict[str, list[Mapping[str, Any]]] = {}
    for row in rows:
        groups.setdefault(route_name(row), []).append(row)
    table = []
    for name, members in groups.items():
        durations = sorted(_ms(r) for r in members)
        table.append({
            "route": name, "count": len(members),
            "failures": sum(1 for r in members if _status(r) >= 400),
            "avgMs": round(sum(durations) / len(durations), 1), "p95Ms": percentile(durations, 0.95),
            "maxMs": durations[-1],
        })
    table.sort(key=lambda r: (-r["count"], r["route"]))
    return table[:limit]


def summarize(rows: Sequence[Mapping[str, Any]], *, window_seconds: int, since: datetime, until: datetime,
              bucket_seconds: int | None = None, truncated: bool = False) -> dict[str, Any]:
    """Totals, latency percentiles, status classes, routes and the timeline for a window."""
    durations = sorted(_ms(r) for r in rows)
    statuses = [_status(r) for r in rows]
    total = len(rows)
    failures = sum(1 for s in statuses if s >= 400)
    by_class: dict[str, int] = {}
    for s in statuses:
        key = f"{s // 100}xx" if s else "unknown"
        by_class[key] = by_class.get(key, 0) + 1
    routes = route_table(rows)
    bucket = bucket_seconds or bucket_for(window_seconds)
    return {
        "windowSeconds": window_seconds,
        "requests": total,
        "requestsPerMinute": round(total / max(1.0, window_seconds / 60), 2),
        "failures": failures,
        "clientErrors": sum(1 for s in statuses if 400 <= s < 500),
        "serverErrors": _server_errors(rows),
        "rateLimited": sum(1 for s in statuses if s == 429),
        "errorRate": round(failures / total * 100, 2) if total else 0.0,
        "avgMs": round(sum(durations) / total, 1) if total else None,
        "p50Ms": percentile(durations, 0.5) or 0.0,
        "p95Ms": percentile(durations, 0.95) or 0.0,
        "p99Ms": percentile(durations, 0.99) or 0.0,
        "activeCallers": len({r.get("subject") for r in rows if r.get("subject")}),
        "statusClasses": by_class,
        "statuses": _by_status(statuses),
        "topRoutes": [{"route": r["route"], "count": r["count"]} for r in routes[:15]],
        "routes": routes,
        "slowest": sorted(routes, key=lambda r: -(r["p95Ms"] or 0))[:10],
        "bucketSeconds": bucket,
        "timeline": timeline(rows, since=since, until=until, bucket_seconds=bucket),
        "truncated": truncated,
    }


def _by_status(statuses: Iterable[int]) -> dict[str, int]:
    """Request count per exact status code (``"200"``, ``"404"``...), as the console's status breakdown."""
    counts: dict[str, int] = {}
    for status in statuses:
        key = str(status) if status else "unknown"
        counts[key] = counts.get(key, 0) + 1
    return counts


def failure_groups(rows: Iterable[Mapping[str, Any]], *, limit: int = 50) -> dict[str, list[dict[str, Any]]]:
    """Failed rows (status >= 400) grouped by caller and by route + status, largest first."""
    callers: dict[str, dict[str, Any]] = {}
    routes: dict[tuple[str, int], dict[str, Any]] = {}
    for row in rows:
        status = _status(row)
        at = _aware(row.get("at"))
        if status < 400 or at is None:
            continue
        error = str(row.get("error") or "")
        subject = str(row.get("subject") or "")
        caller = callers.setdefault(subject, {"subject": subject, "count": 0, "serverErrors": 0,
                                              "clientErrors": 0, "last": at, "lastError": error})
        caller["count"] += 1
        caller["serverErrors" if is_server_error(status, error) else "clientErrors"] += 1
        if at >= caller["last"]:
            caller["last"], caller["lastError"] = at, error or caller["lastError"]
        key = (route_name(row), status)
        route = routes.setdefault(key, {"route": key[0], "status": status, "count": 0, "last": at,
                                        "lastError": error})
        route["count"] += 1
        if at >= route["last"]:
            route["last"], route["lastError"] = at, error or route["lastError"]

    def ranked(groups: Iterable[dict[str, Any]], name: str) -> list[dict[str, Any]]:
        ordered = sorted(groups, key=lambda g: (-g["count"], str(g[name])))[:limit]
        return [{**g, "last": iso(g["last"])} for g in ordered]

    return {"byCaller": ranked(callers.values(), "subject"), "byRoute": ranked(routes.values(), "route")}
