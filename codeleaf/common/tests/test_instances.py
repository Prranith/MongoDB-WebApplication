from __future__ import annotations

import mongomock

from codeleaf.common.clock import FrozenClock
from codeleaf.common.instances import CpuSampler, InstanceMonitor, ProcessProbe


class _Clocks:
    """Fake wall and CPU clocks for a deterministic sampler."""

    def __init__(self) -> None:
        self.wall = 100.0
        self.cpu = 10.0

    def sampler(self) -> CpuSampler:
        return CpuSampler(wall=lambda: self.wall, cpu=lambda: self.cpu)


def test_sampler_needs_a_long_enough_window() -> None:
    clocks = _Clocks()
    sampler = clocks.sampler()

    clocks.wall += 0.1
    assert sampler.percent() is None


def test_sampler_computes_then_repeats_without_resetting_the_window() -> None:
    clocks = _Clocks()
    sampler = clocks.sampler()

    clocks.wall += 1.0
    clocks.cpu += 0.5
    assert sampler.percent() == 50.0

    clocks.wall += 0.1
    clocks.cpu += 0.1
    assert sampler.percent() == 50.0  # same reading, not None

    clocks.wall += 0.2  # 0.3 s since the last window started: a new window
    clocks.cpu += 0.05
    assert sampler.percent() == 50.0  # (0.15 cpu) / 0.3 s


def test_sampler_never_reports_negative_cpu() -> None:
    clocks = _Clocks()
    sampler = clocks.sampler()
    clocks.wall += 1.0
    clocks.cpu -= 1.0
    assert sampler.percent() == 0.0


def test_snapshot_then_instances_keep_the_same_cpu_reading() -> None:
    clocks = _Clocks()
    clock = FrozenClock()
    probe = ProcessProbe(clock, cpu_sampler=clocks.sampler())
    monitor = InstanceMonitor(mongomock.MongoClient(tz_aware=True).db.instances, clock, probe=probe,
                              instance_id="host:1")
    clocks.wall += 2.0
    clocks.cpu += 0.5

    snapshot = monitor.snapshot()
    listed = monitor.instances()

    assert snapshot["cpuPercent"] == 25.0
    assert [row["cpuPercent"] for row in listed if row["current"]] == [25.0]


def test_heartbeat_creates_indexes_once() -> None:
    collection = mongomock.MongoClient(tz_aware=True).db.instances
    monitor = InstanceMonitor(collection, FrozenClock(), instance_id="host:1")

    monitor.heartbeat(force=True)
    monitor.heartbeat(force=True)

    assert {"last_seen", "expireAt_ttl"} <= set(collection.index_information())
