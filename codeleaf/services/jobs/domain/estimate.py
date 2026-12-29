"""How long a queued job will wait before it starts."""

from __future__ import annotations

import math
from dataclasses import dataclass

#: Assumed run time while nothing has finished recently.
DEFAULT_RUN_MS = 2000
MAX_ESTIMATE_SECONDS = 900


@dataclass(frozen=True)
class QueueActivity:
    """The queue as a whole: what is in it now and how recent jobs went (None: none finished recently)."""

    queued: int
    running: int
    average_run_ms: int | None = None
    average_wait_ms: int | None = None


def backlog_seconds(*, ahead: int, running: int, slots: int, average_run_ms: int | None) -> float:
    """Seconds until ``ahead`` jobs have all been given a slot and one more is free.

    With every slot busy, one frees up every ``run time / slots`` seconds on
    average, and each job takes one of those turns.
    """
    return _turns_seconds(max(0, ahead) + 1 - max(0, slots - running), slots, average_run_ms)


def wait_seconds(*, waiting: int, running: int, slots: int, average_run_ms: int | None) -> float:
    """Expected seconds until one of ``waiting`` jobs (this one included) gets a slot.

    A free slot goes to whichever waiting caller asks first, because every caller
    starts its own job before others' (``Drainer.step``). So the place in line does
    not decide the turn: this is the average over all turns a job may get.
    """
    waiting, free = max(1, waiting), max(0, slots - running)
    late = max(0, waiting - free)  # the jobs that do not get one of the free slots
    return _turns_seconds(late * (late + 1) / (2 * waiting), slots, average_run_ms)


def _turns_seconds(turns: float, slots: int, average_run_ms: int | None) -> float:
    run_seconds = (average_run_ms if average_run_ms else DEFAULT_RUN_MS) / 1000
    return min(float(MAX_ESTIMATE_SECONDS), max(0.0, turns) * run_seconds / max(1, slots))


def whole_seconds(wait: float) -> int:
    """An estimate as people read it: whole seconds, at least one (the job still has to be picked up)."""
    return max(1, math.ceil(wait))
