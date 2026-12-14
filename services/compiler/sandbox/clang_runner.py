"""C and C++ compiled by Clang 22 (itself WebAssembly) inside wasmtime.

clang and wasm-ld run as WASI commands with the wasi-libc/libc++ sysroot
mounted read-only at ``/`` and a per-request build directory at ``/work``.
The produced ``wasm32-wasi`` program is then executed once per input, with
no filesystem access at all.
"""

from __future__ import annotations

import gzip
import re
import shutil
import tarfile
import threading
import time
from pathlib import Path

from .common import SandboxOutcome, batch_deadline, budget_exhausted_result, case_text, decode, env_float, report, join_err, limit_notes, make_result, output_limit, run_timeout
from .wasi import RUNTIME_DIR, SandboxUnavailable, compile_module, extract_once, load_module, new_workdir, run_wasi

CLANG_DIR = RUNTIME_DIR / "clang"
CLANG_ASSET = CLANG_DIR / "clang.wasm.gz"
LLD_ASSET = CLANG_DIR / "lld.wasm.gz"
SYSROOT_ASSET = CLANG_DIR / "sysroot.tar.gz"
RESOURCE_DIR = "/lib/clang/22"
TOOL_MEMORY_LIMIT = 1536 << 20
PROGRAM_MEMORY_LIMIT = 512 << 20
STACK_SIZE = 8 << 20
# clang uses up to ~1 GB on large translation units; cap parallel builds so
# concurrent exam submissions cannot exhaust the function's memory.
_build_slots = threading.BoundedSemaphore(2)

_FALLBACK_PATTERNS = (
    (re.compile(r"fatal error: '[^']+' file not found"), "a header that the built-in C/C++ toolchain does not ship"),
    (re.compile(r"exceptions? (?:are |is )?disabled|cannot use '(?:throw|try)'"), "C++ exceptions, which the built-in WebAssembly toolchain does not support"),
    (re.compile(r"\b(?:pthread|std::thread|<thread>|<future>|<mutex>|setjmp|longjmp|signal\.h)\b"), "threads/signals, which the built-in WebAssembly toolchain does not support"),
    (re.compile(r"unsupported|not supported on this target|is not supported", re.I), "a feature the built-in WebAssembly toolchain does not support"),
)


def _extract_sysroot(source: Path, target: Path) -> None:
    with tarfile.open(source, "r:gz") as archive:
        try:
            archive.extractall(target, filter="data")
        except TypeError:  # Python < 3.12 without extraction filters
            archive.extractall(target)


def _tools(wait=None):
    """Load clang and wasm-ld; ``wait`` bounds how long a request blocks."""
    read_clang = lambda: gzip.decompress(CLANG_ASSET.read_bytes())  # noqa: E731
    read_lld = lambda: gzip.decompress(LLD_ASSET.read_bytes())  # noqa: E731
    # Start both compiles before waiting so they run in parallel.
    for name, asset, reader in (("clang", CLANG_ASSET, read_clang), ("lld", LLD_ASSET, read_lld)):
        try:
            load_module(name, asset, reader, wait=0)
        except SandboxUnavailable:
            pass
    sysroot = extract_once("clang-sysroot", SYSROOT_ASSET, _extract_sysroot)
    deadline = None if wait is None else time.monotonic() + wait
    remaining = lambda: None if deadline is None else max(0.0, deadline - time.monotonic())  # noqa: E731
    clang = load_module("clang", CLANG_ASSET, read_clang, wait=remaining())
    lld = load_module("lld", LLD_ASSET, read_lld, wait=remaining())
    return clang, lld, sysroot


def prewarm() -> None:
    _tools(wait=None)


def _clean(text: str) -> str:
    return text.replace("/work/", "")


def _fallback_reason(diagnostics: str) -> str | None:
    for pattern, reason in _FALLBACK_PATTERNS:
        if pattern.search(diagnostics):
            return f"the program uses {reason}"
    return None


# Live terminal runs: stdout is a pipe, which C buffers fully, so a prompt
# printed with printf() would not appear before scanf() waits. Make stdout
# unbuffered, like a real terminal shows every write at once.
_TERMINAL_HEADER = """#include <stdio.h>
static void __attribute__((constructor)) __codeleaf_terminal_stdout(void) { setvbuf(stdout, NULL, _IONBF, 0); }
"""


def _compile(language: str, code: str, work: Path, clang, lld, sysroot: Path, terminal: bool = False) -> tuple[bytes | None, str, str | None]:
    """Return (wasm, diagnostics, fallback_reason)."""
    is_c = language == "c"
    source_name = "main.c" if is_c else "main.cpp"
    (work / source_name).write_text(str(code or ""), encoding="utf-8")
    if terminal:
        (work / "__codeleaf_terminal.h").write_text(_TERMINAL_HEADER, encoding="utf-8")
    include_paths = ([] if is_c else ["/include/c++/v1", "/include/wasm32-wasi/c++/v1"]) + [
        f"{RESOURCE_DIR}/include",
        "/include/wasm32-wasi",
        "/include",
    ]
    cc1 = [
        "clang", "-cc1", "-triple", "wasm32-wasi", "-emit-obj", "-disable-free",
        "-isysroot", "/", "-resource-dir", RESOURCE_DIR, "-fgnuc-version=4.2.1",
    ]
    for path in include_paths:
        cc1 += ["-internal-isystem", path]
    cc1 += [
        "-ferror-limit", "19", "-O2", "-o", "/work/main.o",
        "-std=gnu17" if is_c else "-std=gnu++17",
        "-x", "c" if is_c else "c++", f"/work/{source_name}",
    ]
    if terminal:
        cc1[-3:-3] = ["-include", "/work/__codeleaf_terminal.h"]
    mounts = [(sysroot, "/", False), (work, "/work", True)]
    report(18, f"Compiling {source_name}", f"clang -O2 -std={'gnu17' if is_c else 'gnu++17'} --target=wasm32-wasi", "compile")
    build_deadline = time.monotonic() + env_float("CODE_COMPILE_TIMEOUT_SECONDS", 25.0)
    budget = max(1.0, build_deadline - time.monotonic())
    with _build_slots:
        compiled = run_wasi(clang, cc1, preopens=mounts, timeout=budget, memory_limit=TOOL_MEMORY_LIMIT, output_limit=256 << 10, workdir=work)
        diagnostics = _clean(decode(compiled.stderr) + decode(compiled.stdout))
        if compiled.timed_out:
            return None, "Compilation timed out.", None
        if compiled.exit_code != 0 or not (work / "main.o").is_file():
            if compiled.trap:
                return None, diagnostics, f"the built-in compiler stopped unexpectedly ({compiled.trap})"
            return None, diagnostics or "Compilation failed.", _fallback_reason(diagnostics)

        report(42, "Linking with wasm-ld", "libc" + ("" if is_c else ", libc++"), "link")
        link = [
            "wasm-ld", "-z", f"stack-size={STACK_SIZE}", "-L/lib/wasm32-wasi",
            "/lib/wasm32-wasi/crt1.o", "/work/main.o", "-lc",
        ]
        if not is_c:
            link += ["-lc++", "-lc++abi"]
        link += ["-lm", f"-L{RESOURCE_DIR}/lib/wasi", "-lclang_rt.builtins-wasm32", "-o", "/work/main.wasm"]
        linked = run_wasi(lld, link, preopens=mounts, timeout=max(1.0, build_deadline - time.monotonic()), memory_limit=TOOL_MEMORY_LIMIT, output_limit=256 << 10, workdir=work)
    link_diagnostics = _clean(decode(linked.stderr) + decode(linked.stdout))
    wasm_path = work / "main.wasm"
    if linked.exit_code != 0 or not wasm_path.is_file():
        # Undefined symbols here are almost always libc/libc++ features that
        # wasi-libc lacks; the external providers link against glibc.
        reason = _fallback_reason(link_diagnostics) or "the program needs a library function the WebAssembly C runtime does not provide"
        return None, link_diagnostics or "Linking failed.", reason
    return wasm_path.read_bytes(), diagnostics, None


def run(language: str, code: str, stdins: list[str]) -> SandboxOutcome:
    language = "c" if language == "c" else "cpp"
    from .wasi import is_loaded

    warm = is_loaded("clang") and is_loaded("lld")
    report(8, "Preparing Clang 22 toolchain", "ready" if warm else "first run on this server instance: compiling clang and wasm-ld", "prepare")
    from .wasi import has_precompiled

    default_wait = 25.0 if has_precompiled("clang", CLANG_ASSET) else 8.0
    clang, lld, sysroot = _tools(wait=env_float("CODELEAF_CLANG_WARMUP_WAIT_SECONDS", default_wait))
    work = new_workdir(f"{language}-")
    try:
        wasm, diagnostics, reason = _compile(language, code, work, clang, lld, sysroot)
        if reason:
            return SandboxOutcome(results=[], fallback_reason=reason)
        if wasm is None:
            # A genuine compile error: every test case reports the same diagnostics.
            return SandboxOutcome(results=[make_result("", diagnostics, 1) for _ in stdins])
        report(52, "Loading compiled program", f"{len(wasm) // 1024} KB WebAssembly", "load")
        try:
            program = compile_module(wasm)
        except Exception as exc:
            raise SandboxUnavailable(f"could not load the compiled program: {exc}") from exc

        timeout = run_timeout()
        limit = output_limit()
        results = []
        deadline = batch_deadline()
        total = len(stdins)
        for index, stdin in enumerate(stdins):
            if time.monotonic() >= deadline:
                results.append(budget_exhausted_result())
                continue
            report(55 + 40 * index / total, f"Running {case_text(index, total)}", "./main", "run")
            raw = run_wasi(
                program,
                ["main"],
                stdin=str(stdin or "").encode("utf-8"),
                timeout=timeout,
                memory_limit=PROGRAM_MEMORY_LIMIT,
                output_limit=limit,
            )
            note = limit_notes(raw.timed_out, raw.output_truncated, raw.trap, timeout)
            stderr = decode(raw.stderr)
            # Warnings are compiler output, not program stderr, so they are not
            # mixed into graded output.
            results.append(make_result(decode(raw.stdout), join_err(stderr, note), raw.exit_code))
        return SandboxOutcome(results=results)
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ── Live terminal ───────────────────────────────────────────────────────

def compile_live(language: str, code: str):
    """Compile one program for the live terminal. Returns (module | None, message)."""
    language = "c" if language == "c" else "cpp"
    from .wasi import has_precompiled

    default_wait = 25.0 if has_precompiled("clang", CLANG_ASSET) else 8.0
    clang, lld, sysroot = _tools(wait=env_float("CODELEAF_CLANG_WARMUP_WAIT_SECONDS", default_wait))
    work = new_workdir(f"{language}-live-")
    try:
        wasm, diagnostics, reason = _compile(language, code, work, clang, lld, sysroot, terminal=True)
        if wasm is None:
            return None, diagnostics or (f"This program cannot run here: {reason}." if reason else "Compilation failed.")
        try:
            return compile_module(wasm), diagnostics
        except Exception as exc:
            raise SandboxUnavailable(f"could not load the compiled program: {exc}") from exc
    finally:
        shutil.rmtree(work, ignore_errors=True)


def run_live(program, stdin_file: str, on_stdout, on_stderr, timeout: float):
    return run_wasi(
        program, ["main"], stdin_file=stdin_file, on_stdout=on_stdout, on_stderr=on_stderr,
        timeout=timeout, memory_limit=PROGRAM_MEMORY_LIMIT, output_limit=output_limit(), use_run_slot=False,
    )
