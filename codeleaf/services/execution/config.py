"""Execution settings, parsed from the environment once at start-up."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from codeleaf.common.config import Env
from codeleaf.services.execution.domain.model import PrewarmPolicy, RunLimits
from codeleaf.services.execution.infrastructure.sandbox.paths import (
    RuntimePaths,
    default_cache_dir,
    default_runtime_dir,
)

JAVA_ENGINES = ("auto", "openjdk", "teavm")


@dataclass(frozen=True)
class JavaSettings:
    engine: str = "auto"            # auto: OpenJDK when bundled, else TeaVM | openjdk | teavm
    teavm_concurrency: int = 3      # parallel TeaVM child processes
    servers: int = 2                # warm OpenJDK server JVMs per instance
    heap: str = "512m"
    c1_only: bool = False
    jdk_home: str = ""              # overrides runtimes/jdk


@dataclass(frozen=True)
class ExecutionConfig:
    enabled: bool = True
    prewarm: PrewarmPolicy = field(default_factory=PrewarmPolicy)
    concurrency: int = 4                        # programs running at once on this instance
    limits: RunLimits = field(default_factory=RunLimits)
    batch_budget_seconds: float = 35.0
    python_warmup_wait: float = 20.0
    clang_warmup_wait: float | None = None      # None: 25 s with precompiled modules, else 8 s
    clang_build_concurrency: int = 2            # clang uses ~1 GB on large translation units
    javascript_timeout: float = 3.0
    java: JavaSettings = field(default_factory=JavaSettings)
    runtime_dir: Path = field(default_factory=default_runtime_dir)
    cache_dir: Path = field(default_factory=default_cache_dir)
    job_wait_seconds: float = 25.0
    health_cache_seconds: float = 60.0

    @property
    def paths(self) -> RuntimePaths:
        return RuntimePaths(self.runtime_dir, self.cache_dir)

    @classmethod
    def from_env(cls, env: Env) -> ExecutionConfig:
        engine = env.str("CODELEAF_JAVA_ENGINE", default="auto").lower()
        clang_wait = env.raw("CODELEAF_CLANG_WARMUP_WAIT_SECONDS")
        return cls(
            enabled=env.bool("CODELEAF_SANDBOX", default=True),
            prewarm=PrewarmPolicy.parse(env.str("CODELEAF_SANDBOX_PREWARM", default="auto")),
            concurrency=env.int("CODELEAF_SANDBOX_CONCURRENCY", default=4, minimum=1, maximum=64),
            limits=RunLimits(
                run_timeout=env.float("CODE_EXECUTION_TIMEOUT_SECONDS", default=10.0, minimum=0.5),
                compile_timeout=env.float("CODE_COMPILE_TIMEOUT_SECONDS", default=25.0, minimum=0.5),
                output_limit=env.int("CODE_EXECUTION_OUTPUT_LIMIT_BYTES", default=1 << 20, minimum=4096),
            ),
            batch_budget_seconds=env.float("CODE_BATCH_BUDGET_SECONDS", default=35.0, minimum=0.5),
            python_warmup_wait=env.float("CODELEAF_PYTHON_WARMUP_WAIT_SECONDS", default=20.0, minimum=0.5),
            clang_warmup_wait=None if clang_wait is None else env.float(
                "CODELEAF_CLANG_WARMUP_WAIT_SECONDS", default=8.0, minimum=0.5),
            clang_build_concurrency=env.int("CODELEAF_CLANG_BUILD_CONCURRENCY", default=2, minimum=1, maximum=16),
            javascript_timeout=env.float("JAVASCRIPT_EXECUTION_TIMEOUT_SECONDS", default=3.0, minimum=0.1,
                                         maximum=10.0),
            java=JavaSettings(
                engine=engine if engine in JAVA_ENGINES else "auto",
                teavm_concurrency=env.int("CODELEAF_JAVA_CONCURRENCY", default=3, minimum=1, maximum=32),
                servers=env.int("CODELEAF_JAVA_SERVERS", default=2, minimum=1, maximum=16),
                heap=env.str("CODELEAF_JAVA_HEAP", default="512m"),
                c1_only=env.str("CODELEAF_JAVA_C1_ONLY") == "1",
                jdk_home=env.str("CODELEAF_JDK_HOME"),
            ),
            runtime_dir=default_runtime_dir(env.raw("CODELEAF_RUNTIME_DIR")),
            cache_dir=default_cache_dir(env.raw("CODELEAF_RUNTIME_CACHE")),
            job_wait_seconds=env.float("EXECUTION_JOB_WAIT_SECONDS", default=25.0, minimum=0.0, maximum=55.0),
            health_cache_seconds=env.float("EXECUTION_HEALTH_CACHE_SECONDS", default=60.0, minimum=0.0),
        )
