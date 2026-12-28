from __future__ import annotations

from dataclasses import dataclass, field

from codeleaf.common.config import Env
from codeleaf.services.jobs.domain.settings import INT_LIMITS, QueueSettings


@dataclass(frozen=True)
class JobsConfig:
    """Environment settings. ``defaults`` are what operators' live overrides
    fall back to; sending ``null`` for a live setting restores its default."""

    database: str = "codeleaf_jobs"
    defaults: QueueSettings = field(default_factory=QueueSettings)
    start_window_seconds: float = 10.0
    settings_refresh_seconds: float = 10.0
    drain_secret: str = field(default="", repr=False)
    #: False in a deployment that must never run jobs (one without the code runtimes): its requests
    #: then leave queued work to the deployments that run it, instead of claiming and failing it.
    run_jobs: bool = True

    @classmethod
    def from_env(cls, env: Env) -> JobsConfig:
        def limited(name: str, *names: str, default: int) -> int:
            limit = INT_LIMITS[name]
            return env.int(*names, default=default, minimum=limit.low, maximum=limit.high)

        return cls(
            database=env.str("JOBS_DB_NAME", default="codeleaf_jobs"),
            defaults=QueueSettings(
                slots=limited("slots", "EXECUTION_QUEUE_SLOTS", "EXAM_GRADING_SLOTS", default=8),
                lease_seconds=limited("leaseSeconds", "EXECUTION_QUEUE_LEASE_SECONDS", default=90),
                max_attempts=limited("maxAttempts", "EXECUTION_QUEUE_MAX_ATTEMPTS", default=3),
                enabled=env.bool("EXECUTION_QUEUE", "EXAM_GRADING_QUEUE", default=True),
            ),
            start_window_seconds=env.float("EXECUTION_QUEUE_START_WINDOW_SECONDS", default=10.0,
                                           minimum=1.0, maximum=40.0),
            settings_refresh_seconds=env.float("JOBS_SETTINGS_REFRESH_SECONDS", default=10.0,
                                               minimum=1.0, maximum=300.0),
            drain_secret=env.str("JOBS_DRAIN_SECRET", "EXAM_GRADING_DRAIN_SECRET"),
            run_jobs=env.bool("CODELEAF_RUN_JOBS", default=True),
        )
