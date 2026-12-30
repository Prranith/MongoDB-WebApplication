"""Large runtime modules (CPython, clang, wasm-ld) and unpacked archives.

Compiling clang with Cranelift can take most of a minute on a one-vCPU
serverless instance, so modules compile on a background thread: a request
waits at most a bounded time and otherwise gets
``RuntimeUnavailable(WARMING_UP)``. The build ships precompiled artifacts
(``runtimes/precompiled/<key>.cwasm[.zst|.gz|.xz]``) which only need unpacking and
deserializing; freshly compiled modules are cached under the cache dir.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import lzma
import os
import platform
import shutil
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from codeleaf.common.logging import get_logger
from codeleaf.services.execution.domain.errors import RuntimeUnavailable, UnavailableReason
from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths
from codeleaf.services.execution.infrastructure.sandbox.wasi import WasiEngine, load_wasmtime, wasmtime_version

log = get_logger(__name__)


def _open_zstd(path: Path, mode: str) -> Any:
    try:
        from compression import zstd  # noqa: PLC0415 - Python 3.14+
    except ImportError:
        from backports import zstd  # noqa: PLC0415 - only an instance that unpacks needs it
    # The build packs with a long window (scripts/precompile_runtimes.py): allow it.
    return zstd.open(path, mode, options={zstd.DecompressionParameter.window_log_max: ZSTD_WINDOW_LOG})


#: Window of the zstd artifacts, as a power of two (32 MB).
ZSTD_WINDOW_LOG = 25
#: How an artifact may be packed, the cheapest to unpack first.
_PACKED = ((".cwasm.zst", _open_zstd), (".cwasm.gz", gzip.open), (".cwasm.xz", lzma.open))
#: Every name an artifact may ship under.
ARTIFACT_SUFFIXES = (".cwasm", *(suffix for suffix, _ in _PACKED))


def file_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()[:16]


def read_manifest(precompiled_dir: Path) -> dict:
    """Keys of build-time artifacts, for bundles that dropped the sources."""
    try:
        return json.loads((precompiled_dir / "manifest.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def artifact_key(name: str, source: Path, precompiled_dir: Path) -> str:
    """Name of the precompiled artifact for ``source`` on this wasmtime/platform."""
    if not source.is_file():
        key = read_manifest(precompiled_dir).get(name)
        if key:
            return key
    return (f"{name}-wasmtime{wasmtime_version()}-{platform.system().lower()}-{platform.machine().lower()}-"
            f"{file_digest(source)}")


class ModuleStore:
    """Compiled modules of this instance, prepared at most once each."""

    def __init__(self, engine: WasiEngine, paths: RuntimePaths) -> None:
        self._engine = engine
        self._paths = paths
        self._guard = threading.Lock()
        self._modules: dict[str, Any] = {}
        self._jobs: dict[str, threading.Thread] = {}
        self._errors: dict[str, RuntimeUnavailable] = {}

    def is_loaded(self, name: str) -> bool:
        return name in self._modules

    def has_precompiled(self, name: str, source: Path) -> bool:
        try:
            stem = self._paths.precompiled_dir / artifact_key(name, source, self._paths.precompiled_dir)
        except OSError:
            return False
        return any(stem.with_name(stem.name + suffix).is_file() for suffix in ARTIFACT_SUFFIXES)

    def load(self, name: str, source: Path, read_bytes: Callable[[], bytes], *, wait: float | None) -> Any:
        """The compiled module, starting its preparation if needed; waits up to ``wait``."""
        cached = self._modules.get(name)
        if cached is not None:
            return cached
        if not source.is_file() and not self.has_precompiled(name, source):
            raise RuntimeUnavailable(UnavailableReason.MISSING_ASSET, f"runtime asset is missing: {source.name}")
        load_wasmtime()
        with self._guard:
            job = self._jobs.get(name)
            if job is None or (not job.is_alive() and name not in self._modules):
                self._errors.pop(name, None)
                job = threading.Thread(target=self._prepare, args=(name, source, read_bytes),
                                       name=f"codeleaf-compile-{name}", daemon=True)
                self._jobs[name] = job
                job.start()
        job.join(timeout=None if wait is None else max(0.0, wait))
        module = self._modules.get(name)
        if module is not None:
            return module
        if name in self._errors:
            raise self._errors[name]
        raise RuntimeUnavailable(UnavailableReason.WARMING_UP, f"the {name} runtime is still being prepared")

    def _prepare(self, name: str, source: Path, read_bytes: Callable[[], bytes]) -> None:
        try:
            wasmtime = load_wasmtime()
            engine = self._engine.engine()
            key = artifact_key(name, source, self._paths.precompiled_dir)
            try:
                self._unpack(key)
            except Exception:  # noqa: BLE001 - damaged, or no codec for it: deserialize/compile below
                log.warning("precompiled_module_not_unpacked", module=name, exc_info=True)
            module = self._deserialize(wasmtime, engine, key)
            if module is None:
                module = wasmtime.Module(engine, read_bytes())
                self._store(key, module)
            self._modules[name] = module
        except RuntimeUnavailable as exc:
            self._errors[name] = exc
        except Exception:  # noqa: BLE001 - reported to the waiting request
            self._errors[name] = RuntimeUnavailable(UnavailableReason.PREPARE_FAILED,
                                                    f"could not prepare the {name} runtime")

    def _deserialize(self, wasmtime: Any, engine: Any, key: str) -> Any:
        for candidate in (self._paths.precompiled_dir / f"{key}.cwasm", self._paths.modules_cache / f"{key}.cwasm"):
            if not candidate.is_file():
                continue
            try:
                return wasmtime.Module.deserialize_file(engine, str(candidate))
            except Exception:  # noqa: BLE001 - incompatible artifact: fall back to compiling
                if candidate.parent == self._paths.modules_cache:
                    candidate.unlink(missing_ok=True)
        return None

    def _unpack(self, key: str) -> Path | None:
        """Artifacts ship compressed to fit the function size limit; unpack once for mmap."""
        for suffix, opener in _PACKED:
            packed = self._paths.precompiled_dir / f"{key}{suffix}"
            if not packed.is_file():
                continue
            target = self._paths.modules_cache / f"{key}.cwasm"
            if target.is_file():
                return target
            target.parent.mkdir(parents=True, exist_ok=True)
            partial = target.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
            with opener(packed, "rb") as source, partial.open("wb") as sink:
                shutil.copyfileobj(source, sink, 1 << 20)
            os.replace(partial, target)
            return target
        return None

    def _store(self, key: str, module: Any) -> None:
        target = self._paths.modules_cache / f"{key}.cwasm"
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            partial = target.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
            partial.write_bytes(module.serialize())
            os.replace(partial, target)
        except OSError:
            pass  # the cache is an optimization; a read-only temp dir is fine


class ArchiveCache:
    """Extracts a shipped archive into the cache dir exactly once per instance."""

    def __init__(self, paths: RuntimePaths) -> None:
        self._paths = paths
        self._lock = threading.Lock()

    def extract_once(self, name: str, source: Path, extract: Callable[[Path, Path], None]) -> Path:
        if not source.is_file():
            raise RuntimeUnavailable(UnavailableReason.MISSING_ASSET, f"runtime asset is missing: {source.name}")
        target = self._paths.cache_dir / f"{name}-{file_digest(source)}"
        marker = target / ".complete"
        if marker.is_file():
            return target
        with self._lock:
            if marker.is_file():
                return target
            self._paths.cache_dir.mkdir(parents=True, exist_ok=True)
            staging = Path(tempfile.mkdtemp(prefix=f"{name}-", dir=str(self._paths.cache_dir)))
            try:
                extract(source, staging)
                (staging / ".complete").write_text("ok", encoding="utf-8")
                if target.exists():
                    shutil.rmtree(target, ignore_errors=True)
                os.replace(staging, target)
            except Exception as exc:  # noqa: BLE001 - surfaced as an unavailable runtime
                shutil.rmtree(staging, ignore_errors=True)
                raise RuntimeUnavailable(UnavailableReason.PREPARE_FAILED, f"could not unpack {source.name}") from exc
        return target
