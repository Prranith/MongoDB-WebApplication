"""Java on the bundled OpenJDK with a small pool of warm server JVMs.

A batch is compiled in memory with javac and every test case runs inside a
warm JVM (fresh class loader per case), so a typical submission takes a
fraction of a second instead of a JVM start per case. A case over its time
limit halts that server; the remaining cases continue on a fresh one.
"""

from __future__ import annotations

import atexit
import sys
import threading
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from codeleaf.common import progress
from codeleaf.contracts.execution import CaseResult
from codeleaf.services.execution.domain.budget import BatchBudget, BatchStep
from codeleaf.services.execution.domain.errors import RuntimeUnavailable, UnavailableReason
from codeleaf.services.execution.domain.model import RunLimits
from codeleaf.services.execution.infrastructure.sandbox.java.jdk import (
    JavaServerProcess,
    JdkInstallation,
    SeccompRefused,
    ServerOptions,
)
from codeleaf.services.execution.infrastructure.sandbox.java.protocol import ENGINE, BatchSession, encode_request
from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths

REQUESTS_PER_SERVER = 200  # recycle eventually to bound heap growth


@dataclass(frozen=True)
class PoolSettings:
    servers: int = 2
    options: ServerOptions = ServerOptions()


class JdkServerPool:
    """Owns the warm server processes of this instance."""

    def __init__(self, jdk: JdkInstallation, paths: RuntimePaths, settings: PoolSettings) -> None:
        self._jdk = jdk
        self._paths = paths
        self._settings = settings
        self._ready = threading.Condition(threading.Lock())
        self._idle: list[JavaServerProcess] = []
        self._running = 0
        self._seccomp_failure: str | None = None
        self._closing = False
        self._atexit = False

    @property
    def jdk(self) -> JdkInstallation:
        return self._jdk

    def has_idle(self) -> bool:
        return bool(self._idle)

    def isolation_mode(self) -> str:
        if sys.platform != "linux":
            return "bytecode verifier (seccomp: not Linux)"
        if self._seccomp_failure:
            return f"bytecode verifier (seccomp unavailable: {self._seccomp_failure})"
        return "seccomp + bytecode verifier"

    def acquire(self, startup_budget: float) -> JavaServerProcess:
        setup = self._jdk.setup()
        with self._ready:
            while True:
                while self._idle:
                    server = self._idle.pop()
                    if server.alive():
                        return server
                    self._running -= 1
                if self._running < self._settings.servers:
                    self._running += 1
                    break
                if not self._ready.wait(timeout=startup_budget):
                    raise RuntimeUnavailable(UnavailableReason.BUSY, "all Java servers are busy")
        try:
            return self._start(setup, startup_budget)
        except BaseException:
            with self._ready:
                self._running -= 1
                self._ready.notify()
            raise

    def release(self, server: JavaServerProcess, healthy: bool) -> None:
        if healthy and not self._closing and server.alive() and server.requests < REQUESTS_PER_SERVER:
            with self._ready:
                self._idle.append(server)
                self._ready.notify()
            return
        server.kill()
        with self._ready:
            self._running -= 1
            self._ready.notify()

    def close(self) -> None:
        self._closing = True
        with self._ready:
            idle, self._idle = self._idle, []
            self._running -= len(idle)
        for server in idle:
            server.kill()

    def _start(self, setup, startup_budget: float) -> JavaServerProcess:
        if not self._atexit:
            self._atexit = True
            atexit.register(self.close)
        sandboxed = sys.platform == "linux" and not self._seccomp_failure
        server = JavaServerProcess(setup, self._paths, self._settings.options, sandboxed=sandboxed)
        try:
            server.wait_ready(startup_budget)
        except SeccompRefused as refused:
            self._seccomp_failure = str(refused)
            server = JavaServerProcess(setup, self._paths, self._settings.options, sandboxed=False)
            server.wait_ready(startup_budget)
        return server


class NativeJavaEngine:
    """``JavaEngine`` strategy backed by :class:`JdkServerPool`."""

    name = ENGINE

    def __init__(self, pool: JdkServerPool) -> None:
        self._pool = pool

    def available(self) -> bool:
        return self._pool.jdk.available()

    def ready(self) -> bool:
        return self._pool.has_idle()

    def prepare(self, limits: RunLimits) -> None:
        """Start one warm server so the first run is fast."""
        self._pool.release(self._pool.acquire(limits.compile_timeout + 20), True)

    def run(self, source: str, stdins: Sequence[str], *, main_file: str, entry_class: str, limits: RunLimits,
            budget: BatchBudget, trusted: bool = False) -> list[CaseResult]:
        return self.run_files({main_file: source}, stdins, limits=limits, budget=budget, trusted=trusted)

    def run_files(self, files: Mapping[str, str], stdins: Sequence[str], *, limits: RunLimits, budget: BatchBudget,
                  trusted: bool = False) -> list[CaseResult]:
        total = len(stdins)

        def step(pending: list[int]) -> BatchStep:
            progress.report(0.08, "Using a warm Java runtime" if self._pool.has_idle() else "Starting the Java runtime",
                            "OpenJDK (javac + JVM) on the CodeLeaf server", "prepare")
            server = self._pool.acquire(limits.compile_timeout)
            outcome = None
            try:
                server.requests += 1
                server.send(encode_request(files, [stdins[i] for i in pending], limits, trusted=trusted))
                outcome = BatchSession(server, files, len(pending), limits, total=total, offset=pending[0]).read()
            except (OSError, ValueError) as exc:
                server.kill()
                raise RuntimeUnavailable(UnavailableReason.CRASHED, "Java server communication failed") from exc
            finally:
                self._pool.release(server, bool(outcome and outcome.healthy))
            if outcome.error is not None:
                raise outcome.error
            return BatchStep(cases={pending[position]: case for position, case in outcome.cases.items()},
                             remaining=() if outcome.resume_from is None else tuple(pending[outcome.resume_from:]),
                             compile_error=outcome.compile_error)

        return budget.run_resumable(total, step, engine=ENGINE)
