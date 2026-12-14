"""Shared wasmtime infrastructure for the in-function code sandbox.

Untrusted programs (CPython, clang, wasm-ld and the user's compiled C/C++)
run as WebAssembly modules under wasmtime's WASI implementation. A guest can
only see the directories explicitly preopened for it, receives only the
environment variables passed here, has no sockets, and is stopped by an
epoch deadline (time), a store limit (memory) and an output cap.
"""

from __future__ import annotations

import atexit
import contextlib
import errno
import gzip
import lzma
import hashlib
import os
import platform
import shutil
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Optional

ROOT = Path(__file__).resolve().parents[3]
RUNTIME_DIR = Path(os.getenv("CODELEAF_RUNTIME_DIR") or (ROOT / "runtimes"))
CACHE_ROOT = Path(os.getenv("CODELEAF_RUNTIME_CACHE") or (Path(tempfile.gettempdir()) / "codeleaf-runtimes"))
TICK_SECONDS = 0.01


class SandboxUnavailable(RuntimeError):
    """The in-function runtime cannot run this request; use the fallback chain."""


@dataclass
class WasiResult:
    exit_code: int
    stdout: bytes
    stderr: bytes
    timed_out: bool = False
    trap: str = ""
    output_truncated: bool = False
    duration: float = 0.0


@dataclass
class _State:
    engine: object = None
    linker: object = None
    modules: dict = field(default_factory=dict)


_state = _State()
_engine_lock = threading.Lock()
_module_locks: dict[str, threading.Lock] = {}
_module_locks_guard = threading.Lock()
_extract_lock = threading.Lock()
_run_slots = threading.BoundedSemaphore(max(1, int(os.getenv("CODELEAF_SANDBOX_CONCURRENCY", "4"))))


def _wasmtime():
    try:
        import wasmtime  # noqa: WPS433 - optional heavy dependency
    except Exception as exc:  # pragma: no cover - depends on deployment
        raise SandboxUnavailable(f"wasmtime is not installed: {exc}") from exc
    return wasmtime


def wasmtime_version() -> str:
    try:
        from importlib.metadata import version

        return version("wasmtime")
    except Exception:
        return "unknown"


def make_config():
    """Engine configuration. Precompiled artifacts must use the same settings."""
    wasmtime = _wasmtime()
    config = wasmtime.Config()
    config.epoch_interruption = True
    config.parallel_compilation = True
    return config


def engine():
    if _state.engine is not None:
        return _state.engine
    with _engine_lock:
        if _state.engine is None:
            wasmtime = _wasmtime()
            eng = wasmtime.Engine(make_config())
            linker = wasmtime.Linker(eng)
            linker.define_wasi()

            def tick():
                while _state.engine is not None:
                    time.sleep(TICK_SECONDS)
                    try:
                        eng.increment_epoch()
                    except Exception:
                        return

            _state.linker = linker
            _state.engine = eng
            threading.Thread(target=tick, name="codeleaf-wasm-epoch", daemon=True).start()
            atexit.register(_shutdown)
    return _state.engine


def _shutdown() -> None:
    """Release wasmtime objects before interpreter teardown frees ctypes."""
    modules, _state.modules = _state.modules, {}
    for module in modules.values():
        try:
            module.close()
        except Exception:
            pass
    linker, _state.linker = _state.linker, None
    if linker is not None:
        try:
            linker.close()
        except Exception:
            pass
    _state.engine = None


def _file_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()[:16]


def _manifest() -> dict:
    """Keys of the build-time artifacts, for bundles that omit the sources."""
    try:
        import json

        return json.loads((RUNTIME_DIR / "precompiled" / "manifest.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def cache_key(name: str, source: Path) -> str:
    if not source.is_file():
        key = _manifest().get(name)
        if key:
            return key
    return f"{name}-wasmtime{wasmtime_version()}-{platform.system().lower()}-{platform.machine().lower()}-{_file_digest(source)}"


def is_loaded(name: str) -> bool:
    return name in _state.modules


def has_precompiled(name: str, source: Path) -> bool:
    """True when a build-time artifact exists for this module (cheap to load)."""
    try:
        stem = RUNTIME_DIR / "precompiled" / cache_key(name, source)
        return any(stem.with_name(stem.name + suffix).is_file() for suffix in (".cwasm", ".cwasm.xz", ".cwasm.gz"))
    except Exception:
        return False


def _unpack_precompiled(key: str) -> Optional[Path]:
    """Build artifacts ship compressed (clang is ~140 MB raw, ~36 MB as xz) to
    stay inside the function size limit; unpack once into /tmp for mmap."""
    for suffix, opener in ((".cwasm.xz", lzma.open), (".cwasm.gz", gzip.open)):
        packed = RUNTIME_DIR / "precompiled" / f"{key}{suffix}"
        if not packed.is_file():
            continue
        target = CACHE_ROOT / "modules" / f"{key}.cwasm"
        if target.is_file():
            return target
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
        with opener(packed, "rb") as source, partial.open("wb") as sink:
            shutil.copyfileobj(source, sink, 1 << 20)
        os.replace(partial, target)
        return target
    return None


_module_jobs: dict[str, threading.Thread] = {}
# How each runtime module was obtained on this instance (shown by /api/sandbox/health).
module_info: dict[str, dict] = {}
_module_errors: dict[str, str] = {}


def load_module(name: str, source: Path, read_bytes: Callable[[], bytes], wait: Optional[float] = None):
    """Return a compiled module, compiling it in the background if needed.

    Compiling clang with Cranelift can take most of a minute on a one-vCPU
    serverless instance, which would exceed the request time limit. The
    compile therefore runs in a background thread; a request waits at most
    ``wait`` seconds and otherwise raises :class:`SandboxUnavailable`, so the
    caller tells the user to run again while this instance finishes
    warming up. Compiled modules are serialized to /tmp so later cold loads only
    deserialize them.
    """
    cached = _state.modules.get(name)
    if cached is not None:
        return cached
    if not source.is_file() and not has_precompiled(name, source):
        raise SandboxUnavailable(f"runtime asset is missing: {source.name}")
    with _module_locks_guard:
        job = _module_jobs.get(name)
        if job is None or (not job.is_alive() and name not in _state.modules):
            _module_errors.pop(name, None)
            job = threading.Thread(
                target=_compile_job, args=(name, source, read_bytes),
                name=f"codeleaf-compile-{name}", daemon=True,
            )
            _module_jobs[name] = job
            job.start()
    job.join(timeout=None if wait is None else max(0.0, wait))
    module = _state.modules.get(name)
    if module is not None:
        return module
    if name in _module_errors:
        raise SandboxUnavailable(_module_errors[name])
    raise SandboxUnavailable(f"the {name} runtime is still being prepared on this server instance")


def _compile_job(name: str, source: Path, read_bytes: Callable[[], bytes]) -> None:
    info = module_info.setdefault(name, {})
    started = time.monotonic()
    try:
        wasmtime = _wasmtime()
        eng = engine()
        key = cache_key(name, source)
        info["key"] = key
        try:
            unpacked = _unpack_precompiled(key)
            info["unpack"] = f"{time.monotonic() - started:.1f}s" if unpacked else "no precompiled artifact for this key"
        except OSError as exc:
            info["unpack"] = f"failed: {exc}"
        candidates = [RUNTIME_DIR / "precompiled" / f"{key}.cwasm", CACHE_ROOT / "modules" / f"{key}.cwasm"]
        module = None
        for candidate in candidates:
            if candidate.is_file():
                try:
                    t = time.monotonic()
                    module = wasmtime.Module.deserialize_file(eng, str(candidate))
                    info["source"] = f"deserialized {candidate.name} in {time.monotonic() - t:.2f}s"
                    break
                except Exception as exc:
                    info.setdefault("deserializeErrors", []).append(str(exc).splitlines()[0][:300])
                    if candidate.parent == CACHE_ROOT / "modules":
                        candidate.unlink(missing_ok=True)
        if module is None:
            info["source"] = "compiling from WebAssembly (slow)"
            t = time.monotonic()
            module = wasmtime.Module(eng, read_bytes())
            info["source"] = f"compiled from WebAssembly in {time.monotonic() - t:.1f}s"
            target = CACHE_ROOT / "modules" / f"{key}.cwasm"
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                partial = target.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
                partial.write_bytes(module.serialize())
                os.replace(partial, target)
            except OSError:
                pass  # The cache is an optimization; a read-only /tmp is fine.
        _state.modules[name] = module
        info["readyAfter"] = f"{time.monotonic() - started:.1f}s"
    except Exception as exc:
        _module_errors[name] = f"could not prepare the {name} runtime: {exc}"
        info["error"] = str(exc)[:300]


def compile_module(wasm: bytes):
    """Compile a small user-produced module (for example a linked C program)."""
    wasmtime = _wasmtime()
    return wasmtime.Module(engine(), wasm)


def extract_once(name: str, source: Path, extract: Callable[[Path, Path], None]) -> Path:
    """Extract an archive into the runtime cache exactly once per instance."""
    if not source.is_file():
        raise SandboxUnavailable(f"runtime asset is missing: {source.name}")
    target = CACHE_ROOT / f"{name}-{_file_digest(source)}"
    marker = target / ".complete"
    if marker.is_file():
        return target
    with _extract_lock:
        if marker.is_file():
            return target
        staging = Path(tempfile.mkdtemp(prefix=f"{name}-", dir=str(_ensure_dir(CACHE_ROOT))))
        try:
            extract(source, staging)
            (staging / ".complete").write_text("ok", encoding="utf-8")
            if target.exists():
                shutil.rmtree(target, ignore_errors=True)
            os.replace(staging, target)
        except Exception as exc:
            shutil.rmtree(staging, ignore_errors=True)
            raise SandboxUnavailable(f"could not unpack {source.name}: {exc}") from exc
    return target


def _ensure_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    return path


def new_workdir(prefix: str) -> Path:
    return Path(tempfile.mkdtemp(prefix=prefix, dir=str(_ensure_dir(CACHE_ROOT / "work"))))


def _capture(buffer: bytearray, limit: int, flags: dict, on_write: Optional[Callable[[bytes], None]] = None) -> Callable[[bytes], int]:
    def write(data: bytes) -> int:
        room = limit - len(buffer)
        if room <= 0:
            flags["truncated"] = True
            return -errno.EIO
        chunk = bytes(data[:room])
        buffer.extend(chunk)
        if on_write is not None and chunk:
            try:
                on_write(chunk)   # live terminal: forward output as the program writes it
            except Exception:
                pass
        if len(data) > room:
            flags["truncated"] = True
            return -errno.EIO
        return len(data)

    return write


def run_wasi(
    module,
    argv: list[str],
    *,
    preopens: Iterable[tuple[Path, str, bool]] = (),
    stdin: bytes = b"",
    env: Optional[dict[str, str]] = None,
    timeout: float = 10.0,
    memory_limit: int = 256 << 20,
    output_limit: int = 1 << 20,
    workdir: Optional[Path] = None,
    stdin_file: Optional[str] = None,
    on_stdout: Optional[Callable[[bytes], None]] = None,
    on_stderr: Optional[Callable[[bytes], None]] = None,
    use_run_slot: bool = True,
) -> WasiResult:
    """Run a WASI command module to completion inside a fresh store.

    ``stdin_file`` reads input from an existing path (the live terminal passes
    a named pipe, so the program blocks until the user types); ``on_stdout`` /
    ``on_stderr`` receive output chunks as they are written. Interactive runs
    pass ``use_run_slot=False``: they mostly wait for the user and must not
    hold one of the shared batch slots while doing so.
    """
    wasmtime = _wasmtime()
    eng = engine()
    own_dir = workdir is None
    scratch = new_workdir("run-") if own_dir else workdir
    own_stdin = stdin_file is None
    stdin_path = scratch / f".stdin-{threading.get_ident()}-{time.monotonic_ns()}" if own_stdin else Path(stdin_file)
    if own_stdin:
        stdin_path.write_bytes(stdin or b"")
    stdout, stderr = bytearray(), bytearray()
    flags = {"truncated": False}
    wasi = wasmtime.WasiConfig()
    wasi.argv = list(argv)
    wasi.env = list((env or {}).items())
    for host, guest, writable in preopens:
        wasi.preopen_dir(str(host), guest, bool(writable))
    wasi.stdin_file = str(stdin_path)
    wasi.stdout_custom = _capture(stdout, output_limit, flags, on_stdout)
    wasi.stderr_custom = _capture(stderr, output_limit, flags, on_stderr)

    exit_code = 0
    timed_out = False
    trap = ""
    started = time.monotonic()
    with (_run_slots if use_run_slot else contextlib.nullcontext()):
        store = wasmtime.Store(eng)
        try:
            store.set_wasi(wasi)
            store.set_limits(memory_size=memory_limit, table_elements=1 << 20, instances=4, tables=8, memories=2)
            store.set_epoch_deadline(max(1, int(timeout / TICK_SECONDS)))
            instance = _state.linker.instantiate(store, module)
            instance.exports(store)["_start"](store)
        except wasmtime.ExitTrap as exc:
            exit_code = int(exc.code)
        except wasmtime.Trap as exc:
            message = str(exc)
            code = getattr(exc, "trap_code", None)
            if code == getattr(wasmtime.TrapCode, "INTERRUPT", object()) or "interrupt" in message.lower():
                timed_out = True
                exit_code = 124
            else:
                exit_code = 134
                trap = _trap_summary(message)
        except wasmtime.WasmtimeError as exc:
            message = str(exc)
            if "interrupt" in message.lower():
                timed_out = True
                exit_code = 124
            else:
                exit_code = 134
                trap = _trap_summary(message)
        finally:
            store.close()
            wasi = None
            if own_stdin:
                stdin_path.unlink(missing_ok=True)
            if own_dir:
                shutil.rmtree(scratch, ignore_errors=True)
    return WasiResult(
        exit_code=exit_code,
        stdout=bytes(stdout),
        stderr=bytes(stderr),
        timed_out=timed_out,
        trap=trap,
        output_truncated=flags["truncated"],
        duration=time.monotonic() - started,
    )


def _trap_summary(message: str) -> str:
    lowered = message.lower()
    for marker, text in (
        ("call stack exhausted", "stack overflow"),
        ("stack overflow", "stack overflow"),
        ("out of bounds memory access", "invalid memory access (segmentation fault)"),
        ("unreachable", "program aborted"),
        ("integer divide by zero", "integer division by zero"),
        ("integer overflow", "integer overflow"),
        ("indirect call", "invalid function call"),
        ("memory", "memory limit exceeded"),
    ):
        if marker in lowered:
            return text
    first = message.strip().splitlines()[0] if message.strip() else "runtime error"
    return first[:200]
