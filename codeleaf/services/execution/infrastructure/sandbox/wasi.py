"""wasmtime host for WASI command modules (CPython, clang, wasm-ld, user programs).

A guest sees only the directories preopened for it, receives only the
environment passed here, has no sockets, and is stopped by an epoch deadline
(time), a store limit (memory) and an output cap. ``wasmtime`` is imported
lazily so the service starts without it; a missing package surfaces as
``RuntimeUnavailable(MISSING_DEPENDENCY)``.

The module-level helpers (``make_config``, ``wasmtime_version``) are also used
by ``scripts/precompile_runtimes.py``: precompiled artifacts must be built
with the same engine settings.
"""

from __future__ import annotations

import atexit
import errno
import shutil
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from codeleaf.services.execution.domain import results
from codeleaf.services.execution.domain.errors import RuntimeUnavailable, UnavailableReason
from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths

TICK_SECONDS = 0.01


def load_wasmtime() -> Any:
    try:
        import wasmtime  # noqa: PLC0415 - optional heavy dependency
    except ImportError as exc:
        raise RuntimeUnavailable(UnavailableReason.MISSING_DEPENDENCY, "wasmtime is not installed") from exc
    return wasmtime


def wasmtime_version() -> str:
    try:
        from importlib.metadata import version

        return version("wasmtime")
    except Exception:  # noqa: BLE001 - only used in cache keys
        return "unknown"


def make_config() -> Any:
    """Engine configuration. Precompiled artifacts must use the same settings."""
    wasmtime = load_wasmtime()
    config = wasmtime.Config()
    config.epoch_interruption = True
    config.parallel_compilation = True
    return config


@dataclass(frozen=True)
class WasiResult:
    exit_code: int
    stdout: bytes
    stderr: bytes
    timed_out: bool = False
    trap: str = ""
    output_truncated: bool = False
    duration: float = 0.0

    @property
    def duration_ms(self) -> int:
        return int(self.duration * 1000)

    def to_raw_run(self, *, stderr: str | None = None) -> results.RawRun:
        """Adapter to the domain's ``RawRun``; ``stderr`` overrides the decoded stream
        (for runners that already decoded it)."""
        return results.RawRun(stdout=decode(self.stdout), stderr=decode(self.stderr) if stderr is None else stderr,
                              exit_code=self.exit_code, duration_ms=self.duration_ms, timed_out=self.timed_out,
                              truncated=self.output_truncated, trap=self.trap)


class WasiEngine:
    """One wasmtime engine + linker per instance. An epoch ticker thread runs only while a program does,
    so an idle server uses no CPU for it."""

    def __init__(self, paths: RuntimePaths) -> None:
        self._paths = paths
        self._lock = threading.Lock()
        self._engine: Any = None
        self._linker: Any = None
        self._stop = threading.Event()
        self._running = 0
        self._active = threading.Condition(threading.Lock())

    @property
    def started(self) -> bool:
        return self._engine is not None

    def engine(self) -> Any:
        if self._engine is not None:
            return self._engine
        with self._lock:
            if self._engine is None:
                wasmtime = load_wasmtime()
                engine = wasmtime.Engine(make_config())
                linker = wasmtime.Linker(engine)
                linker.define_wasi()
                self._linker = linker
                self._engine = engine
                threading.Thread(target=self._tick, args=(engine,), name="codeleaf-wasm-epoch", daemon=True).start()
                atexit.register(self.close)
        return self._engine

    def compile(self, wasm: bytes) -> Any:
        """Compile a small module produced at run time (a linked C program)."""
        return load_wasmtime().Module(self.engine(), wasm)

    def run(self, module: Any, argv: list[str], *, preopens: Iterable[tuple[Path, str, bool]] = (),
            stdin: bytes = b"", env: dict[str, str] | None = None, timeout: float = 10.0,
            memory_limit: int = 256 << 20, output_limit: int = 1 << 20, workdir: Path | None = None) -> WasiResult:
        """Run a WASI command module to completion inside a fresh store (Template:
        stage stdin, configure WASI, limit the store, run, classify the outcome)."""
        wasmtime = load_wasmtime()
        engine = self.engine()
        own_dir = workdir is None
        scratch = self._paths.new_workdir("run-") if workdir is None else workdir
        stdin_path = scratch / f".stdin-{threading.get_ident()}-{time.monotonic_ns()}"
        stdin_path.write_bytes(stdin or b"")
        stdout, stderr = bytearray(), bytearray()
        flags = {"truncated": False}
        wasi = _wasi_config(wasmtime, argv, env, preopens, stdin_path, stdout, stderr, output_limit, flags)

        exit_code, timed_out, trap = 0, False, ""
        started = time.monotonic()
        store = wasmtime.Store(engine)
        try:
            store.set_wasi(wasi)
            _limit_store(store, memory_limit, timeout)
            with self._ticking():
                instance = self._linker.instantiate(store, module)
                instance.exports(store)["_start"](store)
        except wasmtime.ExitTrap as exc:
            exit_code = int(exc.code)
        except (wasmtime.Trap, wasmtime.WasmtimeError) as exc:
            exit_code, timed_out, trap = _classify_failure(exc, wasmtime)
        finally:
            store.close()
            stdin_path.unlink(missing_ok=True)
            if own_dir:
                shutil.rmtree(scratch, ignore_errors=True)
        return WasiResult(exit_code=exit_code, stdout=bytes(stdout), stderr=bytes(stderr), timed_out=timed_out,
                          trap=trap, output_truncated=flags["truncated"], duration=time.monotonic() - started)

    def close(self) -> None:
        """Release wasmtime objects before interpreter teardown frees ctypes."""
        self._stop.set()
        with self._active:
            self._active.notify_all()
        linker, self._linker = self._linker, None
        if linker is not None:
            try:
                linker.close()
            except Exception:  # noqa: BLE001 - shutting down
                pass
        self._engine = None

    @contextmanager
    def _ticking(self) -> Iterator[None]:
        """Keep the epoch clock going for the length of one run."""
        with self._active:
            self._running += 1
            self._active.notify_all()
        try:
            yield
        finally:
            with self._active:
                self._running -= 1

    def _tick(self, engine: Any) -> None:
        while not self._stop.wait(TICK_SECONDS):
            with self._active:
                while not self._running and not self._stop.is_set():
                    self._active.wait()
            if self._stop.is_set():
                return
            try:
                engine.increment_epoch()
            except Exception:  # noqa: BLE001 - engine closed
                return


def _wasi_config(wasmtime: Any, argv: list[str], env: dict[str, str] | None,
                 preopens: Iterable[tuple[Path, str, bool]], stdin_path: Path, stdout: bytearray,
                 stderr: bytearray, output_limit: int, flags: dict) -> Any:
    """The guest's whole world: argv, env, preopened dirs, stdin file and capped output."""
    wasi = wasmtime.WasiConfig()
    wasi.argv = list(argv)
    wasi.env = list((env or {}).items())
    for host, guest, writable in preopens:
        wasi.preopen_dir(str(host), guest, bool(writable))
    wasi.stdin_file = str(stdin_path)
    wasi.stdout_custom = _capture(stdout, output_limit, flags)
    wasi.stderr_custom = _capture(stderr, output_limit, flags)
    return wasi


def _limit_store(store: Any, memory_limit: int, timeout: float) -> None:
    """Memory/table limits and the epoch deadline that stops a run on time."""
    store.set_limits(memory_size=memory_limit, table_elements=1 << 20, instances=4, tables=8, memories=2)
    store.set_epoch_deadline(max(1, int(timeout / TICK_SECONDS)))


def _classify_failure(exc: BaseException, wasmtime: Any) -> tuple[int, bool, str]:
    """``(exit_code, timed_out, trap)`` for a trap or wasmtime error: an epoch
    interrupt is a timeout, anything else a trap with a short summary."""
    if getattr(exc, "trap_code", None) == getattr(wasmtime.TrapCode, "INTERRUPT", object()) \
            or _interrupted(str(exc)):
        return results.TIMEOUT_EXIT, True, ""
    return results.TRAP_EXIT, False, trap_summary(str(exc))


def _interrupted(message: str) -> bool:
    # wasmtime reports an epoch deadline as an "interrupt" trap.
    return "interrupt" in message.lower()


def _capture(buffer: bytearray, limit: int, flags: dict) -> Callable[[bytes], int]:
    def write(data: bytes) -> int:
        room = limit - len(buffer)
        if room <= 0:
            flags["truncated"] = True
            return -errno.EIO
        buffer.extend(data[:room])
        if len(data) > room:
            flags["truncated"] = True
            return -errno.EIO
        return len(data)

    return write


_TRAPS = (
    ("call stack exhausted", "stack overflow"),
    ("stack overflow", "stack overflow"),
    ("out of bounds memory access", "invalid memory access (segmentation fault)"),
    ("unreachable", "program aborted"),
    ("integer divide by zero", "integer division by zero"),
    ("integer overflow", "integer overflow"),
    ("indirect call", "invalid function call"),
    ("memory", "memory limit exceeded"),
)


def trap_summary(message: str) -> str:
    """A short, user-facing description of a wasmtime trap."""
    lowered = message.lower()
    for marker, text in _TRAPS:
        if marker in lowered:
            return text
    first = message.strip().splitlines()[0] if message.strip() else "runtime error"
    return first[:200]


def decode(data: bytes) -> str:
    return (data or b"").decode("utf-8", "replace")
