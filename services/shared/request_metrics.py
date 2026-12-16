"""Request telemetry for the admin portal.

Every API request is written to ``request_log`` (kept 7 days) with its
status, duration and the signed-in user, so the admin portal can show load,
latency, error rates and failed requests per user. Writes are unacknowledged
(w=0) so they add next to nothing to a request, and telemetry can never break
one. Each warm serverless instance also upserts a heartbeat with its own
process numbers every 20 seconds into ``instance_metrics``.
"""

from __future__ import annotations

import os
import platform
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone

from utils.logger import get_logger

log = get_logger(__name__)

REQUEST_COLLECTION = "request_log"
INSTANCE_COLLECTION = "instance_metrics"
KEEP_DAYS = 7
HEARTBEAT_SECONDS = 20
SKIP_PREFIXES = ("/api/admin/",)          # the portal's own polling is not user load

INSTANCE_ID = uuid.uuid4().hex[:12]
STARTED_AT = datetime.now(timezone.utc)
_lock = threading.Lock()
_indexed = False
_last_beat = 0.0
_counters = {"requests": 0, "errors": 0, "serverErrors": 0, "totalMs": 0.0}
_cpu_sample = (time.monotonic(), sum(os.times()[:2]))


def enabled() -> bool:
    return os.getenv("REQUEST_METRICS", "1").strip().lower() not in {"0", "false", "no", "off"}


def _db():
    from services.shared.redis_client import get_exam_db
    return get_exam_db()


def _collections():
    global _indexed
    db = _db()
    if db is None:
        return None, None
    requests_coll, instances = db[REQUEST_COLLECTION], db[INSTANCE_COLLECTION]
    if not _indexed:
        with _lock:
            if not _indexed:
                try:
                    requests_coll.create_index("at", expireAfterSeconds=KEEP_DAYS * 86400, name="ttl_at")
                    requests_coll.create_index([("status", 1), ("at", -1)], name="status_at")
                    requests_coll.create_index([("userId", 1), ("at", -1)], name="user_at")
                    requests_coll.create_index([("path", 1), ("at", -1)], name="path_at")
                    instances.create_index("lastSeen", expireAfterSeconds=3600, name="ttl_seen")
                except Exception as exc:          # telemetry must never break a request
                    log.warning("request_metrics_index_failed", error=str(exc)[:200])
                _indexed = True
    return requests_coll, instances


def _fast(coll):
    try:
        from pymongo import WriteConcern
        return coll.with_options(write_concern=WriteConcern(w=0))
    except Exception:
        return coll


def _route_template(request) -> str:
    rule = getattr(request, "url_rule", None)
    return str(rule.rule) if rule is not None else request.path


def _correlation_id() -> str:
    try:
        from flask import g
        return str(g.get("correlation_id") or "")
    except Exception:
        return ""


def record(request, response, duration_ms: float, user: dict | None, error: str = "") -> None:
    """Store one finished API request. Never raises."""
    if not enabled() or not request.path.startswith("/api/") or request.path.startswith(SKIP_PREFIXES):
        return
    status = int(getattr(response, "status_code", 500) or 500)
    with _lock:
        _counters["requests"] += 1
        _counters["totalMs"] += duration_ms
        if status >= 400:
            _counters["errors"] += 1
        if status >= 500:
            _counters["serverErrors"] += 1
    try:
        requests_coll, _ = _collections()
        if requests_coll is None:
            return
        if not error and status >= 400 and response is not None and not getattr(response, "direct_passthrough", False):
            try:
                data = response.get_json(silent=True) or {}
                error = str(data.get("error") or data.get("message") or data.get("code") or "")
            except Exception:
                error = ""
        user = user or {}
        doc = {
            "at": datetime.now(timezone.utc),
            "m": int(time.time() // 60),          # minute bucket, for cheap grouping
            "method": request.method,
            "path": request.path[:300],
            "route": _route_template(request)[:200],
            "status": status,
            "ms": round(duration_ms, 1),
            "userId": user.get("id") or "",
            "email": user.get("email") or "",
            "name": user.get("name") or "",
            "ip": (request.headers.get("X-Forwarded-For") or request.remote_addr or "").split(",")[0].strip()[:64],
            "ua": (request.headers.get("User-Agent") or "")[:200],
            "instance": INSTANCE_ID,
            "region": os.getenv("VERCEL_REGION", ""),
            "correlationId": _correlation_id(),
        }
        if error:
            doc["error"] = str(error)[:400]
        _fast(requests_coll).insert_one(doc)
        heartbeat()
    except Exception as exc:
        log.warning("request_metrics_write_failed", error=str(exc)[:200])


def _read_proc(path: str) -> dict:
    out = {}
    try:
        with open(path, "r", encoding="utf-8") as handle:
            for line in handle:
                key, _, value = line.partition(":")
                out[key.strip()] = value.strip()
    except OSError:
        pass
    return out


def _kb(value: str | None) -> int | None:
    try:
        return int(str(value).split()[0]) * 1024
    except (TypeError, ValueError, IndexError):
        return None


def process_snapshot() -> dict:
    """Numbers about this process and its host, as far as the runtime shows them."""
    global _cpu_sample
    now_mono, cpu_total = time.monotonic(), sum(os.times()[:2])
    with _lock:
        last_mono, last_cpu = _cpu_sample
        _cpu_sample = (now_mono, cpu_total)
        counters = dict(_counters)
    elapsed = max(1e-6, now_mono - last_mono)
    cpu_percent = round(max(0.0, (cpu_total - last_cpu) / elapsed * 100), 1) if elapsed > 0.5 else None
    status = _read_proc("/proc/self/status")
    meminfo = _read_proc("/proc/meminfo")
    rss = _kb(status.get("VmRSS"))
    if rss is None:
        try:
            import resource
            rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024)
        except Exception:
            rss = None
    try:
        load = list(os.getloadavg())
    except (AttributeError, OSError):
        load = None
    mem_total, mem_available = _kb(meminfo.get("MemTotal")), _kb(meminfo.get("MemAvailable"))
    uptime = (datetime.now(timezone.utc) - STARTED_AT).total_seconds()
    return {
        "instance": INSTANCE_ID,
        "region": os.getenv("VERCEL_REGION", "") or "local",
        "pid": os.getpid(),
        "startedAt": STARTED_AT.isoformat(),
        "uptimeSeconds": int(uptime),
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "cpuCount": os.cpu_count(),
        "cpuPercent": cpu_percent,
        "cpuSeconds": round(cpu_total, 2),
        "loadAverage": load,
        "rssBytes": rss,
        "memoryTotalBytes": mem_total,
        "memoryAvailableBytes": mem_available,
        "memoryLimitMb": int(os.getenv("AWS_LAMBDA_FUNCTION_MEMORY_SIZE", "0") or 0) or None,
        "threads": threading.active_count(),
        "requestsServed": counters["requests"],
        "errorsServed": counters["errors"],
        "serverErrorsServed": counters["serverErrors"],
        "avgMs": round(counters["totalMs"] / counters["requests"], 1) if counters["requests"] else None,
    }


def heartbeat(force: bool = False) -> None:
    global _last_beat
    now = time.monotonic()
    if not force and now - _last_beat < HEARTBEAT_SECONDS:
        return
    _last_beat = now
    try:
        _, instances = _collections()
        if instances is None:
            return
        snap = process_snapshot()
        snap["lastSeen"] = datetime.now(timezone.utc)
        _fast(instances).replace_one({"_id": INSTANCE_ID}, {"_id": INSTANCE_ID, **snap}, upsert=True)
    except Exception as exc:
        log.warning("instance_heartbeat_failed", error=str(exc)[:200])


# ── Reading, for the admin portal ────────────────────────────────────────────

def _percentile(values: list, pct: float):
    if not values:
        return None
    values = sorted(values)
    index = min(len(values) - 1, max(0, int(round(pct / 100 * (len(values) - 1)))))
    return values[index]


SAMPLE_FOR_PERCENTILES = 5000


def summary(window_minutes: int = 15) -> dict:
    """Load, latency and errors over the last ``window_minutes``.

    Counts are grouped inside MongoDB (no rows are shipped to the app);
    percentiles come from the newest 5,000 durations only.
    """
    requests_coll, _ = _collections()
    if requests_coll is None:
        return {"available": False}
    now = datetime.now(timezone.utc)
    since = now - timedelta(minutes=window_minutes)
    match = {"$match": {"at": {"$gte": since}}}
    is_error = {"$cond": [{"$gte": ["$status", 400]}, 1, 0]}
    is_server_error = {"$cond": [{"$gte": ["$status", 500]}, 1, 0]}
    totals = next(iter(requests_coll.aggregate([match, {"$group": {
        "_id": None, "n": {"$sum": 1}, "errors": {"$sum": is_error}, "serverErrors": {"$sum": is_server_error},
        "msSum": {"$sum": "$ms"}}}])), None) or {}
    per_minute = {row["_id"]: row for row in requests_coll.aggregate([match, {"$group": {
        "_id": "$m", "requests": {"$sum": 1}, "errors": {"$sum": is_error}, "msSum": {"$sum": "$ms"}}}])}
    per_route = list(requests_coll.aggregate([match, {"$group": {
        "_id": {"method": "$method", "route": "$route"}, "count": {"$sum": 1}, "errors": {"$sum": is_error},
        "msSum": {"$sum": "$ms"}, "maxMs": {"$max": "$ms"}}}, {"$sort": {"count": -1}}, {"$limit": 40}]))
    statuses = {str(row["_id"]): row["n"] for row in requests_coll.aggregate([match, {"$group": {"_id": "$status", "n": {"$sum": 1}}}])}
    users = next(iter(requests_coll.aggregate([
        {"$match": {"at": {"$gte": since}, "userId": {"$nin": ["", None]}}},
        {"$group": {"_id": "$userId"}}, {"$count": "n"}])), {}) or {}
    sample = list(requests_coll.find({"at": {"$gte": since}}, {"_id": 0, "ms": 1, "m": 1, "method": 1, "route": 1})
                  .sort("at", -1).limit(SAMPLE_FOR_PERCENTILES))
    durations = [float(r.get("ms") or 0) for r in sample]
    minute_ms: dict = {}
    route_ms: dict = {}
    for r in sample:
        minute_ms.setdefault(r.get("m"), []).append(float(r.get("ms") or 0))
        route_ms.setdefault(f"{r.get('method', '')} {r.get('route', '')}", []).append(float(r.get("ms") or 0))
    first_minute = int(since.timestamp() // 60) + 1
    timeline = []
    for minute in range(first_minute, first_minute + window_minutes):
        row = per_minute.get(minute) or {}
        count = row.get("requests", 0)
        timeline.append({"t": datetime.fromtimestamp(minute * 60, tz=timezone.utc).isoformat(), "requests": count,
                         "errors": row.get("errors", 0), "p95": _percentile(minute_ms.get(minute, []), 95),
                         "avg": round(row.get("msSum", 0) / count, 1) if count else None})
    route_rows = []
    for row in per_route:
        name = f"{(row['_id'] or {}).get('method', '')} {(row['_id'] or {}).get('route', '')}"
        route_rows.append({"route": name, "count": row["count"], "errors": row["errors"],
                           "avgMs": round(row["msSum"] / row["count"], 1) if row["count"] else None,
                           "p95Ms": _percentile(route_ms.get(name, []), 95), "maxMs": row.get("maxMs")})
    total = int(totals.get("n") or 0)
    errors = int(totals.get("errors") or 0)
    return {
        "available": True,
        "windowMinutes": window_minutes,
        "requests": total,
        "requestsPerMinute": round(total / max(1, window_minutes), 2),
        "errors": errors,
        "serverErrors": int(totals.get("serverErrors") or 0),
        "errorRate": round(errors / total * 100, 2) if total else 0.0,
        "avgMs": round(float(totals.get("msSum") or 0) / total, 1) if total else None,
        "p50Ms": _percentile(durations, 50),
        "p95Ms": _percentile(durations, 95),
        "p99Ms": _percentile(durations, 99),
        "percentileSample": len(durations),
        "activeUsers": int(users.get("n") or 0),
        "statuses": statuses,
        "timeline": timeline,
        "routes": route_rows,
        "slowest": sorted(route_rows, key=lambda v: -(v["p95Ms"] or 0))[:10],
    }


def failures(limit: int = 100, user_id: str = "", path: str = "", status: str = "", hours: int = 24, before: str = "") -> dict:
    requests_coll, _ = _collections()
    if requests_coll is None:
        return {"available": False, "items": [], "byUser": [], "byRoute": []}
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    query: dict = {"at": {"$gte": since}, "status": {"$gte": 400}}
    if status == "5xx":
        query["status"] = {"$gte": 500}
    elif status == "4xx":
        query["status"] = {"$gte": 400, "$lt": 500}
    elif status.isdigit():
        query["status"] = int(status)
    if user_id:
        query["userId"] = user_id
    if path:
        import re
        query["path"] = re.compile(re.escape(path[:100]))
    limit = max(1, min(limit, 500))
    page_query = dict(query)
    if before:
        try:
            page_query["at"] = {"$gte": since, "$lt": datetime.fromisoformat(before.replace("Z", "+00:00"))}
        except ValueError:
            pass
    items = list(requests_coll.find(page_query, {"_id": 0}).sort("at", -1).limit(limit + 1))
    next_before = None
    if len(items) > limit:
        items = items[:limit]
        last = items[-1]["at"]
        next_before = (last if last.tzinfo else last.replace(tzinfo=timezone.utc)).isoformat()
    by_user = list(requests_coll.aggregate([
        {"$match": {"at": {"$gte": since}, "status": {"$gte": 400}}},
        {"$group": {"_id": "$userId", "email": {"$last": "$email"}, "name": {"$last": "$name"}, "count": {"$sum": 1},
                    "serverErrors": {"$sum": {"$cond": [{"$gte": ["$status", 500]}, 1, 0]}}, "last": {"$max": "$at"}}},
        {"$sort": {"count": -1}}, {"$limit": 50},
    ]))
    by_route = list(requests_coll.aggregate([
        {"$match": {"at": {"$gte": since}, "status": {"$gte": 400}}},
        {"$group": {"_id": {"route": "$route", "status": "$status"}, "count": {"$sum": 1}, "last": {"$max": "$at"}}},
        {"$sort": {"count": -1}}, {"$limit": 50},
    ]))
    return {
        "available": True,
        "hours": hours,
        "items": items,
        "nextBefore": next_before,
        "byUser": [{"userId": r["_id"] or "", "email": r.get("email") or "", "name": r.get("name") or "",
                    "count": r["count"], "serverErrors": r["serverErrors"], "last": r.get("last")} for r in by_user],
        "byRoute": [{"route": (r["_id"] or {}).get("route"), "status": (r["_id"] or {}).get("status"),
                     "count": r["count"], "last": r.get("last")} for r in by_route],
    }


def user_activity(user_id: str, limit: int = 100) -> dict:
    requests_coll, _ = _collections()
    if requests_coll is None or not user_id:
        return {"recent": [], "failed": [], "totals": {}}
    since = datetime.now(timezone.utc) - timedelta(days=KEEP_DAYS)
    recent = list(requests_coll.find({"userId": user_id}, {"_id": 0}).sort("at", -1).limit(limit))
    failed = list(requests_coll.find({"userId": user_id, "status": {"$gte": 400}}, {"_id": 0}).sort("at", -1).limit(limit))
    total = requests_coll.count_documents({"userId": user_id, "at": {"$gte": since}})
    errors = requests_coll.count_documents({"userId": user_id, "at": {"$gte": since}, "status": {"$gte": 400}})
    return {"recent": recent, "failed": failed, "totals": {"requests7d": total, "failed7d": errors}}


def instances() -> list:
    _, coll = _collections()
    if coll is None:
        return []
    heartbeat(force=True)
    since = datetime.now(timezone.utc) - timedelta(minutes=10)
    return list(coll.find({"lastSeen": {"$gte": since}}).sort("lastSeen", -1))
