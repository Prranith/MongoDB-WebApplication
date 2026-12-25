"""C and C++: Clang 22 and wasm-ld (themselves WebAssembly) under wasmtime.

clang and wasm-ld run as WASI commands with the wasi-libc/libc++ sysroot
mounted read-only at ``/`` and a per-request build directory at ``/work``.
The produced ``wasm32-wasi`` program then runs once per input with no
filesystem access at all.
"""

from __future__ import annotations

import gzip
import re
import shutil
import tarfile
import threading
import time
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from typing import Any

from codeleaf.common import progress
from codeleaf.contracts.execution import CaseResult, Language
from codeleaf.services.execution.application.ports import RunJob
from codeleaf.services.execution.domain import results
from codeleaf.services.execution.domain.budget import case_text
from codeleaf.services.execution.domain.errors import RuntimeUnavailable, UnavailableReason, Unsupported
from codeleaf.services.execution.infrastructure.sandbox.modules import ArchiveCache, ModuleStore
from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths
from codeleaf.services.execution.infrastructure.sandbox.wasi import WasiEngine, decode, load_wasmtime

CLANG_ASSET = Path("clang") / "clang.wasm.gz"
LLD_ASSET = Path("clang") / "lld.wasm.gz"
SYSROOT_ASSET = Path("clang") / "sysroot.tar.gz"
RESOURCE_DIR = "/lib/clang/22"
TOOL_MEMORY_LIMIT = 1536 << 20
PROGRAM_MEMORY_LIMIT = 512 << 20
STACK_SIZE = 8 << 20
TOOL_OUTPUT_LIMIT = 256 << 10

# Diagnostics meaning "the toolchain lacks this", not "the program is wrong".
_UNSUPPORTED = (
    (re.compile(r"fatal error: '[^']+' file not found"), "a header that the C/C++ toolchain does not ship"),
    (re.compile(r"exceptions? (?:are |is )?disabled|cannot use '(?:throw|try)'"),
     "C++ exceptions, which the WebAssembly toolchain does not support"),
    (re.compile(r"\b(?:pthread|std::thread|<thread>|<future>|<mutex>|setjmp|longjmp|signal\.h)\b"),
     "threads or signals, which the WebAssembly toolchain does not support"),
    (re.compile(r"unsupported|not supported on this target|is not supported", re.I),
     "a feature the WebAssembly toolchain does not support"),
)


def unsupported_feature(diagnostics: str) -> str | None:
    for pattern, feature in _UNSUPPORTED:
        if pattern.search(diagnostics):
            return feature
    return None


@dataclass(frozen=True)
class ClangProfile:
    """How one C-family language is compiled and linked (Strategy as data)."""

    source_name: str
    standard: str
    frontend: str                    # clang ``-x`` value
    include_paths: tuple[str, ...]   # searched before the shared sysroot headers
    link_libs: tuple[str, ...]       # linked right after libc
    link_label: str                  # progress text


PROFILES: Mapping[Language, ClangProfile] = MappingProxyType({
    Language.C: ClangProfile("main.c", "gnu17", "c", (), (), "libc"),
    Language.CPP: ClangProfile("main.cpp", "gnu++17", "c++", ("/include/c++/v1", "/include/wasm32-wasi/c++/v1"),
                               ("-lc++", "-lc++abi"), "libc, libc++"),
})


@dataclass(frozen=True)
class _Toolchain:
    clang: Any
    lld: Any
    sysroot: Path


@dataclass(frozen=True)
class _Build:
    wasm: bytes | None
    diagnostics: str


class ClangRunner:
    languages = tuple(PROFILES)
    engine = "clang-wasi"

    def __init__(self, wasi: WasiEngine, modules: ModuleStore, archives: ArchiveCache, paths: RuntimePaths, *,
                 warmup_wait: float | None, build_slots: threading.BoundedSemaphore) -> None:
        self._wasi = wasi
        self._modules = modules
        self._archives = archives
        self._paths = paths
        self._clang = paths.runtime_dir / CLANG_ASSET
        self._lld = paths.runtime_dir / LLD_ASSET
        self._sysroot = paths.runtime_dir / SYSROOT_ASSET
        self._warmup_wait = warmup_wait
        self._build_slots = build_slots

    def ready(self) -> bool:
        return self._modules.is_loaded("clang") and self._modules.is_loaded("lld")

    def prepare(self) -> None:
        self._tools(wait=None)

    def warm_by_default(self) -> bool:
        """Only when the build shipped precompiled modules: compiling clang
        speculatively would cost a cold instance a CPU-minute."""
        return self._modules.has_precompiled("clang", self._clang) and self._modules.has_precompiled("lld", self._lld)

    def run(self, job: RunJob) -> list[CaseResult]:
        progress.report(0.08, "Preparing Clang 22 toolchain",
                        "ready" if self.ready() else "first run on this server: preparing clang and wasm-ld", "prepare")
        wait = self._warmup_wait
        if wait is None:
            wait = 25.0 if self._modules.has_precompiled("clang", self._clang) else 8.0
        tools = self._tools(wait=wait)
        work = self._paths.new_workdir(f"{job.language.value}-")
        try:
            started = time.monotonic()
            build = self._build(job, work, tools)
            if build.wasm is None:
                elapsed = int((time.monotonic() - started) * 1000)
                return [results.compile_error(build.diagnostics, engine=self.engine, duration_ms=elapsed)
                        for _ in job.stdins]
            progress.report(0.52, "Loading compiled program", f"{len(build.wasm) // 1024} KB WebAssembly", "load")
            try:
                program = self._wasi.compile(build.wasm)
            except Exception as exc:  # noqa: BLE001 - a toolchain/runtime mismatch, not a program error
                raise RuntimeUnavailable(UnavailableReason.CRASHED, "could not load the compiled program") from exc
            total = len(job.stdins)

            def run_one(index: int, stdin: str) -> CaseResult:
                progress.report(0.55 + 0.4 * index / total, f"Running {case_text(index, total)}", "./main", "run")
                raw = self._wasi.run(program, ["main"], stdin=stdin.encode("utf-8"), timeout=job.limits.run_timeout,
                                     memory_limit=PROGRAM_MEMORY_LIMIT, output_limit=job.limits.output_limit)
                # Compiler warnings are not program output, so they never mix into graded stderr.
                return results.from_run(raw.to_raw_run(), engine=self.engine, timeout=job.limits.run_timeout)

            return job.budget.run_cases(job.stdins, run_one, engine=self.engine)
        finally:
            shutil.rmtree(work, ignore_errors=True)

    # Toolchain -------------------------------------------------------------
    def _tools(self, wait: float | None) -> _Toolchain:
        load_wasmtime()  # fail fast before unpacking anything
        read_clang = lambda: gzip.decompress(self._clang.read_bytes())  # noqa: E731
        read_lld = lambda: gzip.decompress(self._lld.read_bytes())  # noqa: E731
        # Start both compiles before waiting so they run in parallel.
        for name, asset, reader in (("clang", self._clang, read_clang), ("lld", self._lld, read_lld)):
            try:
                self._modules.load(name, asset, reader, wait=0)
            except RuntimeUnavailable as exc:
                if exc.reason is not UnavailableReason.WARMING_UP:
                    raise
        sysroot = self._archives.extract_once("clang-sysroot", self._sysroot, _extract_tar)
        deadline = None if wait is None else time.monotonic() + wait

        def remaining() -> float | None:
            return None if deadline is None else max(0.0, deadline - time.monotonic())

        clang = self._modules.load("clang", self._clang, read_clang, wait=remaining())
        lld = self._modules.load("lld", self._lld, read_lld, wait=remaining())
        return _Toolchain(clang, lld, sysroot)

    def _build(self, job: RunJob, work: Path, tools: _Toolchain) -> _Build:
        profile = PROFILES[job.language]
        (work / profile.source_name).write_text(job.source, encoding="utf-8")
        mounts = [(tools.sysroot, "/", False), (work, "/work", True)]
        progress.report(0.18, f"Compiling {profile.source_name}",
                        f"clang -O2 -std={profile.standard} --target=wasm32-wasi", "compile")
        deadline = time.monotonic() + job.limits.compile_timeout
        with self._build_slots:
            compiled = self._wasi.run(tools.clang, _cc1_args(profile), preopens=mounts,
                                      timeout=max(1.0, deadline - time.monotonic()), memory_limit=TOOL_MEMORY_LIMIT,
                                      output_limit=TOOL_OUTPUT_LIMIT, workdir=work)
            diagnostics = _clean(decode(compiled.stderr) + decode(compiled.stdout))
            if compiled.timed_out:
                return _Build(None, "Compilation timed out.")
            if compiled.exit_code != 0 or not (work / "main.o").is_file():
                if compiled.trap:
                    raise RuntimeUnavailable(UnavailableReason.CRASHED, f"the compiler stopped ({compiled.trap})")
                _raise_if_unsupported(diagnostics)
                return _Build(None, diagnostics or "Compilation failed.")
            progress.report(0.42, "Linking with wasm-ld", profile.link_label, "link")
            linked = self._wasi.run(tools.lld, _link_args(profile), preopens=mounts,
                                    timeout=max(1.0, deadline - time.monotonic()), memory_limit=TOOL_MEMORY_LIMIT,
                                    output_limit=TOOL_OUTPUT_LIMIT, workdir=work)
        link_diagnostics = _clean(decode(linked.stderr) + decode(linked.stdout))
        wasm_path = work / "main.wasm"
        if linked.exit_code != 0 or not wasm_path.is_file():
            _raise_if_unsupported(link_diagnostics)
            return _Build(None, link_diagnostics or "Linking failed.")
        return _Build(wasm_path.read_bytes(), diagnostics)


def _raise_if_unsupported(diagnostics: str) -> None:
    feature = unsupported_feature(diagnostics)
    if feature:
        raise Unsupported(feature)


def _cc1_args(profile: ClangProfile) -> list[str]:
    include_paths = [*profile.include_paths, f"{RESOURCE_DIR}/include", "/include/wasm32-wasi", "/include"]
    args = ["clang", "-cc1", "-triple", "wasm32-wasi", "-emit-obj", "-disable-free",
            "-isysroot", "/", "-resource-dir", RESOURCE_DIR, "-fgnuc-version=4.2.1"]
    for path in include_paths:
        args += ["-internal-isystem", path]
    return args + ["-ferror-limit", "19", "-O2", "-o", "/work/main.o", f"-std={profile.standard}",
                   "-x", profile.frontend, f"/work/{profile.source_name}"]


def _link_args(profile: ClangProfile) -> list[str]:
    return ["wasm-ld", "-z", f"stack-size={STACK_SIZE}", "-L/lib/wasm32-wasi", "/lib/wasm32-wasi/crt1.o",
            "/work/main.o", "-lc", *profile.link_libs,
            "-lm", f"-L{RESOURCE_DIR}/lib/wasi", "-lclang_rt.builtins-wasm32", "-o", "/work/main.wasm"]


def _clean(text: str) -> str:
    return text.replace("/work/", "")


def _extract_tar(source: Path, target: Path) -> None:
    with tarfile.open(source, "r:gz") as archive:
        archive.extractall(target, filter="data")
