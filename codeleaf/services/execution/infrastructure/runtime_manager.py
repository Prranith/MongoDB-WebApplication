"""Owns every piece of runtime state of this instance.

The wasmtime engine and its loaded modules, unpacked archives, the warm JVM
pool, the semaphores and the warm-up threads all live here, built once by
``module.py`` from :class:`ExecutionConfig`. Nothing is module-level, so two
platforms in one process (tests) never share runtimes.

Pattern: Factory / composition root. It only builds runtimes and owns their
lifecycle; the health probe gets the narrow ``trusted`` adapter
(:class:`TrustedJavaProbe`), never this object.
"""

from __future__ import annotations

import threading

from codeleaf.services.execution.application.admission import AdmissionControl
from codeleaf.services.execution.application.ports import LanguageRunner
from codeleaf.services.execution.application.registry import RunnerRegistry
from codeleaf.services.execution.application.warmup import Warmup
from codeleaf.services.execution.config import ExecutionConfig
from codeleaf.services.execution.infrastructure.sandbox.clang_runner import ClangRunner
from codeleaf.services.execution.infrastructure.sandbox.java.jdk import JdkInstallation, ServerOptions
from codeleaf.services.execution.infrastructure.sandbox.java.native import JdkServerPool, NativeJavaEngine, PoolSettings
from codeleaf.services.execution.infrastructure.sandbox.java.runner import JavaEngine, JavaRunner
from codeleaf.services.execution.infrastructure.sandbox.java.teavm import TeaVMEngine
from codeleaf.services.execution.infrastructure.sandbox.java.trusted_probe import TrustedJavaProbe
from codeleaf.services.execution.infrastructure.sandbox.javascript_runner import JavaScriptRunner
from codeleaf.services.execution.infrastructure.sandbox.modules import ArchiveCache, ModuleStore
from codeleaf.services.execution.infrastructure.sandbox.python_runner import PythonRunner
from codeleaf.services.execution.infrastructure.sandbox.wasi import WasiEngine


class RuntimeManager:
    def __init__(self, config: ExecutionConfig) -> None:
        self._config = config
        self.paths = config.paths
        self._wasi = WasiEngine(self.paths)
        self._modules = ModuleStore(self._wasi, self.paths)
        self._archives = ArchiveCache(self.paths)
        self._jdk = JdkInstallation(self.paths, configured_home=config.java.jdk_home)
        self._pool = JdkServerPool(self._jdk, self.paths, PoolSettings(
            servers=config.java.servers, options=ServerOptions(heap=config.java.heap, c1_only=config.java.c1_only)))
        self._java = JavaRunner(self._java_engines(), limits=config.limits)
        self.registry = RunnerRegistry()
        for runner in self._runners():
            self.registry.register(runner)
        self.admission = AdmissionControl(config.concurrency)
        self.warmup = Warmup(self.registry)
        self.trusted = TrustedJavaProbe(self._java, self._pool, budget_seconds=config.batch_budget_seconds)

    def close(self) -> None:
        """Explicit teardown (tests, embedded platforms).

        The process lifecycle does not call this: ``JdkServerPool`` and
        ``WasiEngine`` register their own ``atexit`` hooks when first started.
        """
        self._pool.close()
        self._wasi.close()

    # Wiring -------------------------------------------------------------------
    def _runners(self) -> list[LanguageRunner]:
        return [
            PythonRunner(self._wasi, self._modules, self._archives, self.paths,
                         warmup_wait=self._config.python_warmup_wait),
            ClangRunner(self._wasi, self._modules, self._archives, self.paths,
                        warmup_wait=self._config.clang_warmup_wait,
                        build_slots=threading.BoundedSemaphore(self._config.clang_build_concurrency)),
            self._java,
            JavaScriptRunner(timeout=self._config.javascript_timeout),
        ]

    def _java_engines(self) -> list[JavaEngine]:
        native = NativeJavaEngine(self._pool)
        teavm = TeaVMEngine(self.paths.runtime_dir / "teavm",
                            threading.BoundedSemaphore(self._config.java.teavm_concurrency))
        chains: dict[str, list[JavaEngine]] = {"auto": [native, teavm], "openjdk": [native], "teavm": [teavm]}
        return chains.get(self._config.java.engine, chains["auto"])
