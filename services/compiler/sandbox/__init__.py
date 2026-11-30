"""In-function code execution for Python, C, C++ and Java.

Everything here runs inside the Vercel Python function itself:

* Python  - CPython 3.14 compiled to WASI, run by wasmtime
* C, C++  - Clang 22 + wasm-ld compiled to WASI, run by wasmtime; the
            resulting program also runs under wasmtime
* Java    - javac + TeaVM (Wasm GC) inside SpiderMonkey, in a child process

``run`` returns a :class:`SandboxOutcome`. When ``fallback_reason`` is set,
the program needs something the built-in runtimes cannot provide and the
caller should use the external providers (Piston, then Paiza).
"""

from __future__ import annotations

import os
import threading

from .common import ENGINE, SandboxOutcome
from .wasi import SandboxUnavailable

SUPPORTED = {"python", "c", "cpp", "java"}


def enabled() -> bool:
    return os.getenv("CODELEAF_SANDBOX", "1").strip().lower() not in {"0", "false", "off", "no"}


def run(language: str, code: str, stdins: list[str], entry_class: str = "") -> SandboxOutcome:
    language = str(language or "").strip().lower()
    if language == "python":
        from . import python_runner

        return python_runner.run(code, stdins)
    if language in {"c", "cpp"}:
        from . import clang_runner

        return clang_runner.run(language, code, stdins)
    if language == "java":
        from . import java_runner

        return java_runner.run(code, stdins, entry_class)
    raise SandboxUnavailable(f"no built-in runtime for {language}")


def prewarm(languages: str | None = None) -> threading.Thread | None:
    """Compile runtime modules in the background so first requests are fast.

    Controlled by ``CODELEAF_SANDBOX_PREWARM``: ``auto`` (default: Python,
    plus Clang when precompiled modules were shipped), ``all``, ``none`` or a
    comma-separated list of languages.
    """
    if not enabled():
        return None
    wanted = (languages if languages is not None else os.getenv("CODELEAF_SANDBOX_PREWARM", "auto")).lower()
    if wanted in {"", "0", "none", "off"}:
        return None
    def choose_targets() -> set:
        if wanted != "auto":
            return {"python", "c"} if wanted == "all" else {part.strip() for part in wanted.split(",")}
        # Python always; Clang only when the build shipped precompiled modules,
        # so a cold start never spends a CPU-minute compiling it speculatively.
        targets = {"python"}
        try:
            from . import clang_runner
            from .wasi import has_precompiled

            if has_precompiled("clang", clang_runner.CLANG_ASSET) and has_precompiled("lld", clang_runner.LLD_ASSET):
                targets.add("c")
        except Exception:
            pass
        return targets

    def warm():
        targets = choose_targets()
        if "python" in targets:
            try:
                from . import python_runner

                python_runner.prewarm()
            except Exception:
                pass
        if "java" in targets or wanted == "auto":
            try:
                from . import java_native

                java_native.prewarm()
            except Exception:
                pass
        if targets & {"c", "cpp"}:
            try:
                from . import clang_runner

                clang_runner.prewarm()
            except Exception:
                pass

    thread = threading.Thread(target=warm, name="codeleaf-sandbox-prewarm", daemon=True)
    thread.start()
    return thread


__all__ = ["ENGINE", "SUPPORTED", "SandboxOutcome", "SandboxUnavailable", "enabled", "prewarm", "run"]
