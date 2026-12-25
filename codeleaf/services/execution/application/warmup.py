"""Background runtime preparation, so a user's first run does not pay for it."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterable

from codeleaf.common.logging import get_logger
from codeleaf.contracts.execution import Language
from codeleaf.services.execution.application.ports import LanguageRunner
from codeleaf.services.execution.application.registry import RunnerRegistry
from codeleaf.services.execution.domain.errors import SandboxError
from codeleaf.services.execution.domain.model import PrewarmMode, PrewarmPolicy

log = get_logger(__name__)


class Warmup:
    """Prepares runners on daemon threads; one preparation per runner at a time."""

    def __init__(self, registry: RunnerRegistry, *, monotonic: Callable[[], float] = time.monotonic) -> None:
        self._registry = registry
        self._now = monotonic
        self._guard = threading.Lock()
        self._locks: dict[int, threading.Lock] = {}
        self._threads: dict[int, threading.Thread] = {}

    # Commands ---------------------------------------------------------------
    def start(self, languages: Iterable[Language]) -> None:
        for runner in self._registry.runners_for(languages):
            if not runner.ready():
                self._spawn(runner)

    def start_policy(self, policy: PrewarmPolicy) -> threading.Thread | None:
        """Prepare what the policy selects, one runtime after another (cold
        instances often have a single CPU, so sequential is fastest per runtime)."""
        if policy.mode is PrewarmMode.NONE:
            return None
        thread = threading.Thread(target=self._run_policy, args=(policy,), name="codeleaf-prewarm", daemon=True)
        thread.start()
        return thread

    def wait(self, languages: Iterable[Language], timeout: float) -> list[Language]:
        wanted = [language for language in dict.fromkeys(languages) if self._registry.has(language)]
        deadline = self._now() + max(0.0, timeout)
        threads = [self._spawn(runner) for runner in self._registry.runners_for(wanted) if not runner.ready()]
        for thread in threads:
            thread.join(max(0.0, deadline - self._now()))
        return [language for language in wanted if self._registry.get(language).ready()]

    def prepare_now(self, runner: LanguageRunner) -> None:
        with self._lock_for(runner):
            if runner.ready():
                return
            started = self._now()
            try:
                runner.prepare()
                log.info("runtime_prepared", engine=runner.engine, seconds=round(self._now() - started, 2))
            except SandboxError as exc:
                log.info("runtime_not_prepared", engine=runner.engine, reason=str(exc)[:300])
            except Exception:  # noqa: BLE001 - warm-up is best effort
                log.warning("runtime_prepare_failed", engine=runner.engine, exc_info=True)

    # Internals --------------------------------------------------------------
    def policy_targets(self, policy: PrewarmPolicy) -> list[LanguageRunner]:
        if policy.mode is PrewarmMode.NONE:
            return []
        if policy.mode is PrewarmMode.EXPLICIT:
            return self._registry.runners_for(policy.languages)
        return [runner for runner in self._registry.runners() if _safe_default(runner)]

    def _run_policy(self, policy: PrewarmPolicy) -> None:
        for runner in self.policy_targets(policy):
            self.prepare_now(runner)

    def _spawn(self, runner: LanguageRunner) -> threading.Thread:
        with self._guard:
            thread = self._threads.get(id(runner))
            if thread is not None and thread.is_alive():
                return thread
            thread = threading.Thread(target=self.prepare_now, args=(runner,), daemon=True,
                                      name=f"codeleaf-warm-{runner.engine}")
            self._threads[id(runner)] = thread
            thread.start()
            return thread

    def _lock_for(self, runner: LanguageRunner) -> threading.Lock:
        with self._guard:
            return self._locks.setdefault(id(runner), threading.Lock())


def _safe_default(runner: LanguageRunner) -> bool:
    try:
        return runner.warm_by_default()
    except Exception:  # noqa: BLE001 - a probe failure means "do not warm"
        return False
