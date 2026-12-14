"""CPython 3.14 (WASI build) running inside wasmtime."""

from __future__ import annotations

import re
import shutil
import sys
import time
import zipfile
from pathlib import Path

from .common import SandboxOutcome, batch_deadline, budget_exhausted_result, case_text, decode, env_float, report, join_err, limit_notes, make_result, output_limit, run_timeout
from .wasi import RUNTIME_DIR, extract_once, load_module, new_workdir, run_wasi

PYTHON_ARCHIVE = RUNTIME_DIR / "python" / "python-3.14.9-wasi_sdk-24.zip"
MEMORY_LIMIT = 512 << 20

# Standard-library modules that exist on a normal CPython but not in the WASI
# build, plus third-party packages. Importing either means the program needs
# the external runtime rather than having a bug.
_WASI_MISSING = {
    "_ctypes", "ctypes", "_multiprocessing", "multiprocessing", "_socket", "socket", "ssl", "_ssl",
    "_sqlite3", "sqlite3", "_tkinter", "tkinter", "readline", "_curses", "curses", "_dbm", "dbm",
    "_lzma", "lzma", "_bz2", "bz2", "subprocess", "_posixsubprocess", "select", "selectors",
    "mmap", "resource", "fcntl", "termios", "pty", "grp", "pwd", "_uuid", "_hashlib",
    "concurrent", "asyncio", "threading", "_thread", "zoneinfo", "_zoneinfo",
}
_MODULE_RE = re.compile(r"(?:ModuleNotFoundError|ImportError): (?:No module named|cannot import name [^\n]* from) '([\w.]+)'")
_UNSUPPORTED_RE = re.compile(
    r"OSError: \[Errno (?:52|58)\]|can't start new thread|not supported on this platform|"
    r"RuntimeError: can't create new thread|No module named '_\w+'",
)


def _extract(source: Path, target: Path) -> None:
    with zipfile.ZipFile(source) as archive:
        archive.extractall(target)


def _prepare(wait=None):
    home = extract_once("python-3.14.9", PYTHON_ARCHIVE, _extract)
    wasm = home / "python.wasm"
    lib = home / "lib"
    if not wasm.is_file() or not lib.is_dir():
        from .wasi import SandboxUnavailable

        raise SandboxUnavailable("python runtime archive is incomplete")
    module = load_module("python", wasm, wasm.read_bytes, wait=wait)
    return module, lib


def prewarm() -> None:
    _prepare(wait=None)


def _needs_fallback(stderr: str) -> str | None:
    match = _MODULE_RE.search(stderr)
    if match:
        name = match.group(1)
        root = name.split(".")[0]
        stdlib = getattr(sys, "stdlib_module_names", set())
        if root in _WASI_MISSING or name in _WASI_MISSING or root not in stdlib:
            return f"Python module '{name}' is not available in the built-in runtime"
    if _UNSUPPORTED_RE.search(stderr):
        return "the program uses an operating-system feature the built-in Python runtime does not provide"
    return None


def run(code: str, stdins: list[str]) -> SandboxOutcome:
    from .wasi import is_loaded

    report(8, "Preparing Python 3.14 runtime", "ready" if is_loaded("python") else "first run on this server instance: compiling the interpreter", "prepare")
    module, lib = _prepare(wait=env_float("CODELEAF_PYTHON_WARMUP_WAIT_SECONDS", 20.0))
    report(22, "Python runtime ready", "CPython 3.14 (WebAssembly) in an isolated sandbox", "prepare")
    timeout = run_timeout()
    limit = output_limit()
    work = new_workdir("py-")
    try:
        (work / "main.py").write_text(str(code or ""), encoding="utf-8")
        results = []
        deadline = batch_deadline()
        total = len(stdins)
        for index, stdin in enumerate(stdins):
            if time.monotonic() >= deadline:
                results.append(budget_exhausted_result())
                continue
            report(25 + 70 * index / total, f"Running {case_text(index, total)}", "python main.py", "run")
            raw = run_wasi(
                module,
                ["python", "-X", "utf8", "-B", "/work/main.py"],
                preopens=[(lib, "/lib", False), (work, "/work", False)],
                stdin=str(stdin or "").encode("utf-8"),
                env={
                    "PYTHONHOME": "/",
                    "PYTHONDONTWRITEBYTECODE": "1",
                    "PYTHONIOENCODING": "utf-8",
                    "PYTHONUNBUFFERED": "1",
                },
                timeout=timeout,
                memory_limit=MEMORY_LIMIT,
                output_limit=limit,
                workdir=work,
            )
            stderr = decode(raw.stderr)
            if not raw.timed_out:
                reason = _needs_fallback(stderr)
                if reason:
                    return SandboxOutcome(results=[], fallback_reason=reason)
            if raw.trap == "stack overflow":
                note = "RecursionError: maximum recursion depth exceeded (stack overflow)."
            else:
                note = limit_notes(raw.timed_out, raw.output_truncated, raw.trap, timeout)
            results.append(make_result(decode(raw.stdout), join_err(stderr, note), raw.exit_code))
        return SandboxOutcome(results=results)
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ── Live terminal ───────────────────────────────────────────────────────

def prepare_live():
    """Load the interpreter for a live terminal run (raises SandboxUnavailable)."""
    return _prepare(wait=env_float("CODELEAF_PYTHON_WARMUP_WAIT_SECONDS", 20.0))


def run_live(code: str, prepared, stdin_file: str, on_stdout, on_stderr, timeout: float):
    module, lib = prepared
    work = new_workdir("py-live-")
    try:
        (work / "main.py").write_text(str(code or ""), encoding="utf-8")
        return run_wasi(
            module,
            ["python", "-X", "utf8", "-B", "/work/main.py"],
            preopens=[(lib, "/lib", False), (work, "/work", False)],
            stdin_file=stdin_file,
            env={"PYTHONHOME": "/", "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"},
            timeout=timeout, memory_limit=MEMORY_LIMIT, output_limit=output_limit(), workdir=work,
            on_stdout=on_stdout, on_stderr=on_stderr, use_run_slot=False,
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)
