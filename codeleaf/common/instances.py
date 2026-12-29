"""Process numbers for every warm instance of the app.

:class:`ProcessProbe` reads this process's CPU, memory and uptime with the
standard library only (``/proc`` on Linux, ``ctypes`` on Windows, ``resource``
elsewhere); any number the platform does not expose is ``None``.

:class:`InstanceMonitor` is also a request recorder: it counts the requests
this process served and, at most every ``HEARTBEAT_SECONDS``, upserts its
snapshot into a shared collection so the admin console can list every
instance seen recently (serverless platforms run several at once).
"""

from __future__ import annotations

import os
import platform
import sys
import threading
import time
from collections import deque
from collections.abc import Callable
from datetime import timedelta
from typing import Any

from pymongo import DESCENDING
from pymongo.collection import Collection

from codeleaf.common.clock import Clock, SystemClock
from codeleaf.common.persistence.mongo import LazyIndexes, Outage, unacknowledged
from codeleaf.common.request_stats import is_server_error
from codeleaf.common.telemetry import INSTANCE_ID


def _read_proc(path: str) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                key, _, value = line.partition(":")
                values[key.strip()] = value.strip()
    except OSError:
        pass
    return values


def _kib(value: str | None) -> int | None:
    try:
        return int(str(value).split()[0]) * 1024
    except (TypeError, ValueError, IndexError):
        return None


def _windows_rss() -> int | None:
    import ctypes
    from ctypes import wintypes

    class Counters(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]

    counters = Counters()
    counters.cb = ctypes.sizeof(Counters)
    kernel32, psapi = ctypes.windll.kernel32, ctypes.windll.psapi  # type: ignore[attr-defined]
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    if not psapi.GetProcessMemoryInfo(kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
        return None
    return int(counters.WorkingSetSize)


def _windows_host_memory() -> tuple[int | None, int | None]:
    import ctypes
    from ctypes import wintypes

    class Status(ctypes.Structure):
        _fields_ = [("dwLength", wintypes.DWORD), ("dwMemoryLoad", wintypes.DWORD),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

    status = Status()
    status.dwLength = ctypes.sizeof(Status)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):  # type: ignore[attr-defined]
        return None, None
    return int(status.ullTotalPhys), int(status.ullAvailPhys)


def resident_memory() -> tuple[int | None, str]:
    """(bytes, source) of this process's resident memory; source says how it was measured."""
    rss = _kib(_read_proc("/proc/self/status").get("VmRSS"))
    if rss is not None:
        return rss, "current"
    if sys.platform == "win32":
        try:
            return _windows_rss(), "current"
        except Exception:  # noqa: BLE001 - optional on any platform
            return None, ""
    try:
        import resource

        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return peak * (1 if sys.platform == "darwin" else 1024), "peak"
    except Exception:  # noqa: BLE001
        return None, ""


def host_memory() -> tuple[int | None, int | None]:
    """(total, available) bytes of the host, when the platform shows them."""
    info = _read_proc("/proc/meminfo")
    if info:
        return _kib(info.get("MemTotal")), _kib(info.get("MemAvailable"))
    if sys.platform == "win32":
        try:
            return _windows_host_memory()
        except Exception:  # noqa: BLE001
            return None, None
    return None, None


def load_average() -> list[float] | None:
    try:
        return [round(v, 2) for v in os.getloadavg()]
    except (AttributeError, OSError):
        return None


def process_cpu_seconds() -> float:
    times = os.times()
    return times.user + times.system


class CpuSampler:
    """CPU % of this process over the last measured window (Value Object; Command-Query Separation).

    A new window starts only once ``MIN_INTERVAL`` seconds have passed since
    the last one; a read inside the window returns the last computed percent
    and leaves the window alone, so several readers (a heartbeat, the admin
    overview) never reset each other's measurement. The wall and CPU clocks
    are injectable for tests.
    """

    MIN_INTERVAL = 0.25  # shorter windows are too noisy to mean anything

    def __init__(self, *, wall: Callable[[], float] = time.perf_counter,
                 cpu: Callable[[], float] = process_cpu_seconds) -> None:
        self._wall = wall
        self._cpu = cpu
        self._lock = threading.Lock()
        self._last_wall = wall()
        self._last_cpu = cpu()
        self._last_percent: float | None = None

    def percent(self) -> float | None:
        with self._lock:
            now = self._wall()
            elapsed = now - self._last_wall
            if elapsed < self.MIN_INTERVAL:
                return self._last_percent
            cpu = self._cpu()
            self._last_percent = round(max(0.0, (cpu - self._last_cpu) / elapsed * 100), 1)
            self._last_wall, self._last_cpu = now, cpu
            return self._last_percent


class ProcessProbe:
    """Numbers about this process. CPU % comes from a :class:`CpuSampler`."""

    def __init__(self, clock: Clock | None = None, *, memory_limit_mb: int = 0,
                 cpu_sampler: CpuSampler | None = None) -> None:
        self._clock = clock or SystemClock()
        self._started_at = self._clock.now()
        self._memory_limit_mb = memory_limit_mb or None
        self._cpu = cpu_sampler or CpuSampler(cpu=self._cpu_seconds)

    @staticmethod
    def _cpu_seconds() -> float:
        return process_cpu_seconds()

    def cpu_percent(self) -> float | None:
        return self._cpu.percent()

    def snapshot(self) -> dict[str, Any]:
        rss, rss_source = resident_memory()
        total, available = host_memory()
        return {
            "pid": os.getpid(),
            "startedAt": self._started_at,
            "uptimeSeconds": max(0, int((self._clock.now() - self._started_at).total_seconds())),
            "python": sys.version.split()[0],
            "platform": platform.platform(terse=True),
            "cpuCount": os.cpu_count(),
            "cpuPercent": self.cpu_percent(),
            "cpuSeconds": round(self._cpu_seconds(), 2),
            "loadAverage": load_average(),
            "rssBytes": rss,
            "rssSource": rss_source,
            "memoryTotalBytes": total,
            "memoryAvailableBytes": available,
            "memoryLimitMb": self._memory_limit_mb,
            "threads": threading.active_count(),
        }


class InstanceMonitor:
    """Request counters for this process plus heartbeats from every warm instance."""

    HEARTBEAT_SECONDS = 20.0
    RECENT = timedelta(minutes=10)
    RETENTION = timedelta(hours=1)
    #: What the "recent" counters cover: whether a server is failing is judged from these.
    COUNTED_MINUTES = 5

    def __init__(self, collection: Collection, clock: Clock | None = None, *, probe: ProcessProbe | None = None,
                 instance_id: str = INSTANCE_ID, region: str = "", outage: Outage | None = None) -> None:
        self._collection = collection
        self._fast = unacknowledged(collection)
        self._indexes = LazyIndexes(collection, ttl=True,
                                    indexes=[([("lastSeen", DESCENDING)], {"name": "last_seen"})])
        self._clock = clock or SystemClock()
        self._outage = outage or Outage(self._clock)
        self._probe = probe or ProcessProbe(self._clock)
        self._instance_id = instance_id
        self._region = region
        self._lock = threading.Lock()
        self._counters = {"requests": 0, "failures": 0, "serverErrors": 0, "totalMs": 0.0}
        self._minutes: deque[list[int]] = deque(maxlen=self.COUNTED_MINUTES)   # [minute, requests, server errors]
        self._last_beat: float | None = None

    @property
    def instance_id(self) -> str:
        return self._instance_id

    # RequestRecorder ----------------------------------------------------------
    def record(self, *, status: int, duration_ms: float, error: str = "", **_: Any) -> None:
        failed = is_server_error(status, error)
        minute = int(self._clock.monotonic() // 60)
        with self._lock:
            if not self._minutes or self._minutes[-1][0] != minute:
                self._minutes.append([minute, 0, 0])
            self._minutes[-1][1] += 1
            self._minutes[-1][2] += failed
            self._counters["requests"] += 1
            self._counters["totalMs"] += float(duration_ms or 0)
            if status >= 400:
                self._counters["failures"] += 1
            if failed:
                self._counters["serverErrors"] += 1
        self.heartbeat()

    # Reads ----------------------------------------------------------------------
    def snapshot(self) -> dict[str, Any]:
        """This process, now."""
        with self._lock:
            counters = dict(self._counters)
            oldest = int(self._clock.monotonic() // 60) - self.COUNTED_MINUTES
            recent = [counted for counted in self._minutes if counted[0] > oldest]
        served = counters["requests"]
        return {
            "instance": self._instance_id, "region": self._region or "local", **self._probe.snapshot(),
            "requestsServed": served, "failuresServed": counters["failures"],
            "serverErrorsServed": counters["serverErrors"],
            "recentRequests": sum(counted[1] for counted in recent),
            "recentServerErrors": sum(counted[2] for counted in recent),
            "avgMs": round(counters["totalMs"] / served, 1) if served else None,
        }

    def instances(self) -> list[dict[str, Any]]:
        """Every instance that sent a heartbeat in the last ten minutes (this one included), newest first."""
        self.heartbeat(force=True)
        since = self._clock.now() - self.RECENT
        try:
            rows = list(self._collection.find({"lastSeen": {"$gte": since}}, {"expireAt": 0})
                        .sort("lastSeen", DESCENDING).limit(100))
        except Exception:  # noqa: BLE001 - heartbeats are best-effort
            return [{**self.snapshot(), "lastSeen": self._clock.now(), "current": True}]
        for row in rows:
            row["instance"] = row.pop("_id", row.get("instance"))
            row["current"] = row["instance"] == self._instance_id
        return rows

    def heartbeat(self, *, force: bool = False) -> None:
        now = self._clock.monotonic()
        with self._lock:
            if not force and self._last_beat is not None and now - self._last_beat < self.HEARTBEAT_SECONDS:
                return
            self._last_beat = now
        if self._outage.skip():
            return
        try:
            seen = self._clock.now()
            doc = {**self.snapshot(), "lastSeen": seen, "expireAt": seen + self.RETENTION}
            doc.pop("instance", None)
            with self._outage.watch():
                self._indexes.ensure()
                self._fast.replace_one({"_id": self._instance_id}, doc, upsert=True)
        except Exception:  # noqa: BLE001 - heartbeats must never fail a request
            pass
