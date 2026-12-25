"""Python: CPython 3.14 (WASI build) under wasmtime."""

from __future__ import annotations

import re
import shutil
import sys
import zipfile
from pathlib import Path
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

ARCHIVE = Path("python") / "python-3.14.9-wasi_sdk-24.zip"
MEMORY_LIMIT = 512 << 20
STACK_OVERFLOW_NOTE = "RecursionError: maximum recursion depth exceeded (stack overflow)."
_ENV = {"PYTHONHOME": "/", "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"}

# Standard-library modules a normal CPython has but the WASI build lacks.
WASI_MISSING = frozenset({
    "_ctypes", "ctypes", "_multiprocessing", "multiprocessing", "_socket", "socket", "ssl", "_ssl",
    "_sqlite3", "sqlite3", "_tkinter", "tkinter", "readline", "_curses", "curses", "_dbm", "dbm",
    "_lzma", "lzma", "_bz2", "bz2", "subprocess", "_posixsubprocess", "select", "selectors",
    "mmap", "resource", "fcntl", "termios", "pty", "grp", "pwd", "_uuid", "_hashlib",
    "concurrent", "asyncio", "threading", "_thread", "zoneinfo", "_zoneinfo",
})
_MISSING_MODULE = re.compile(
    r"(?:ModuleNotFoundError|ImportError): (?:No module named|cannot import name [^\n]* from) '([\w.]+)'")
_OS_FEATURE = re.compile(
    r"OSError: \[Errno (?:52|58)\]|can't start new thread|not supported on this platform|"
    r"RuntimeError: can't create new thread|No module named '_\w+'")


def unsupported_feature(stderr: str) -> str | None:
    """Classify a failed program's stderr: does it need something WASI lacks?"""
    match = _MISSING_MODULE.search(stderr)
    if match:
        name = match.group(1)
        root = name.split(".")[0]
        stdlib = getattr(sys, "stdlib_module_names", frozenset())
        if root in WASI_MISSING or name in WASI_MISSING or root not in stdlib:
            return f"the Python module '{name}' is not available"
    if _OS_FEATURE.search(stderr):
        return "an operating-system feature the WebAssembly Python runtime does not provide"
    return None


class PythonRunner:
    languages = (Language.PYTHON,)
    engine = "cpython-wasi"

    def __init__(self, wasi: WasiEngine, modules: ModuleStore, archives: ArchiveCache, paths: RuntimePaths, *,
                 warmup_wait: float) -> None:
        self._wasi = wasi
        self._modules = modules
        self._archives = archives
        self._archive = paths.runtime_dir / ARCHIVE
        self._paths = paths
        self._warmup_wait = warmup_wait

    def ready(self) -> bool:
        return self._modules.is_loaded("python")

    def prepare(self) -> None:
        self._load(wait=None)

    def warm_by_default(self) -> bool:
        return True

    def run(self, job: RunJob) -> list[CaseResult]:
        progress.report(0.08, "Preparing Python 3.14 runtime",
                        "ready" if self.ready() else "first run on this server: preparing the interpreter", "prepare")
        module, lib = self._load(wait=self._warmup_wait)
        progress.report(0.22, "Python runtime ready", "CPython 3.14 (WebAssembly) in an isolated sandbox", "prepare")
        work = self._paths.new_workdir("py-")
        try:
            (work / "main.py").write_text(job.source, encoding="utf-8")
            total = len(job.stdins)

            def run_one(index: int, stdin: str) -> CaseResult:
                progress.report(0.25 + 0.7 * index / total, f"Running {case_text(index, total)}", "python main.py",
                                "run")
                return self._run_case(module, lib, work, stdin, job)

            return job.budget.run_cases(job.stdins, run_one, engine=self.engine)
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def _run_case(self, module: Any, lib: Path, work: Path, stdin: str, job: RunJob) -> CaseResult:
        raw = self._wasi.run(module, ["python", "-X", "utf8", "-B", "/work/main.py"],
                             preopens=[(lib, "/lib", False), (work, "/work", False)],
                             stdin=stdin.encode("utf-8"), env=_ENV, timeout=job.limits.run_timeout,
                             memory_limit=MEMORY_LIMIT, output_limit=job.limits.output_limit, workdir=work)
        stderr = decode(raw.stderr)
        if not raw.timed_out and raw.exit_code != 0:
            feature = unsupported_feature(stderr)
            if feature:
                raise Unsupported(feature)
        run = raw.to_raw_run(stderr=stderr)
        note = STACK_OVERFLOW_NOTE if raw.trap == "stack overflow" else None
        return results.from_run(run, engine=self.engine, timeout=job.limits.run_timeout, trap_note=note)

    def _load(self, wait: float | None) -> tuple[Any, Path]:
        load_wasmtime()  # fail fast before unpacking anything
        home = self._archives.extract_once("python-3.14.9", self._archive, _extract_zip)
        wasm, lib = home / "python.wasm", home / "lib"
        if not wasm.is_file() or not lib.is_dir():
            raise RuntimeUnavailable(UnavailableReason.MISSING_ASSET, "the Python runtime archive is incomplete")
        return self._modules.load("python", wasm, wasm.read_bytes, wait=wait), lib


def _extract_zip(source: Path, target: Path) -> None:
    with zipfile.ZipFile(source) as archive:
        archive.extractall(target)
