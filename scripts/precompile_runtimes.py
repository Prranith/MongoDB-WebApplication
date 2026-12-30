"""Prepare the built-in code runtimes during the Vercel build.

1. Precompile the WebAssembly runtimes (CPython, clang, wasm-ld).
2. Bundle a real JDK for Java: download Eclipse Temurin (checksum-verified),
   trim it with jlink, and compile the CodeLeaf Java server.

Every step is optional: a failure is printed and the deployment continues
(the affected language then uses its slower path).

Step 1 detail:

A cold serverless instance would otherwise spend up to a minute of CPU
compiling clang and wasm-ld with Cranelift before it can run C/C++. The
Vercel build runs on the same Linux x86-64 platform as the functions, so the
modules are compiled here once and shipped in ``runtimes/precompiled/``; an
instance then only memory-maps them.

The artifacts are named by
``codeleaf.services.execution.infrastructure.sandbox.modules.artifact_key``. A
function host whose CPU cannot use an artifact ignores it and compiles the
module itself, so this step can only make cold starts faster, never break
execution. Failures are reported but never fail the deployment.

Usage: python3 scripts/precompile_runtimes.py [python] [clang] [lld] [jdk]
"""

from __future__ import annotations

import gzip
import hashlib
import importlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER_SOURCE = (ROOT / "codeleaf" / "services" / "execution" / "infrastructure" / "sandbox" / "java"
                 / "CodeLeafJavaServer.java")
WASMTIME_VERSION = "51.0.0"  # keep equal to requirements.txt
# Features newer than AVX2 vary between server CPUs; leaving them out keeps the
# artifacts loadable on any x86-64 host the functions may land on.
PORTABLE_ENABLE = ["has_sse3", "has_ssse3", "has_sse41", "has_sse42", "has_popcnt"]
PORTABLE_DISABLE = [
    "has_avx512f", "has_avx512dq", "has_avx512vl", "has_avx512vbmi", "has_avx512bitalg",
]


ZSTD_PACKAGE = "backports.zstd>=1.0"  # keep equal to requirements.txt


def ensure_packages() -> None:
    """wasmtime and a zstd codec: a build container has only the standard library."""
    missing = []
    try:
        import wasmtime  # noqa: F401
    except ImportError:
        missing.append(f"wasmtime=={WASMTIME_VERSION}")
    if zstd_codec() is None:
        missing.append(ZSTD_PACKAGE)
    if not missing:
        return
    target = Path(tempfile.gettempdir()) / "codeleaf-build-deps"
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
         "--target", str(target), *missing],
        check=True,
    )
    sys.path.insert(0, str(target))
    importlib.invalidate_caches()


def zstd_codec():
    try:
        from compression import zstd
    except ImportError:
        try:
            from backports import zstd
        except ImportError:
            return None
    return zstd


# Written to runtimes/build-report.json for operators,
# because Vercel build logs are not readable from the deployed app.
REPORT: dict = {"steps": {}, "python": sys.version.split()[0], "platform": sys.platform}


def record(step: str, status: str, **details) -> None:
    REPORT["steps"][step] = {"status": status, **details}


def write_report() -> None:
    try:
        REPORT["sizesMB"] = {
            child.name: round(_size_mb(child), 1) for child in (ROOT / "runtimes").iterdir() if child.name != "build-report.json"
        }
        REPORT["finishedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        (ROOT / "runtimes" / "build-report.json").write_text(json.dumps(REPORT, indent=1), encoding="utf-8")
    except Exception as exc:
        print(f"[report] could not write build report: {exc}")


JDK_FEATURE = os.getenv("CODELEAF_JDK_VERSION", "25")  # current LTS
# javac plus what exam programs use; java.xml/java.sql/java.desktop are left out
# to stay inside the function size limit (programs importing them fall back).
JDK_MODULES = os.getenv("CODELEAF_JDK_MODULES", "java.base,java.compiler,jdk.compiler,java.logging")
# The function bundle limit on this project is 250 MB (measured). Runtimes get
# this share; the rest is code and Python packages (~60 MB).
RUNTIME_BUDGET_MB = float(os.getenv("CODELEAF_RUNTIME_BUDGET_MB", "170"))


def build_jdk() -> None:
    """Download Temurin, jlink a small runtime with javac, build the server."""
    runtime = ROOT / "runtimes"
    target = runtime / "jdk"
    server_dir = runtime / "jdk-server"
    server_source = SERVER_SOURCE
    if sys.platform != "linux":
        print("[jdk] skipped: the bundled JDK is built on Linux only")
        return
    current = hashlib.sha256(server_source.read_bytes()).hexdigest()[:16]
    marker = server_dir / "source.sha"
    if (target / "bin" / "java").is_file() and marker.is_file() and marker.read_text(encoding="utf-8").strip() == current:
        print("[jdk] already present")
        return
    machine = os.uname().machine.lower()
    arch = {"x86_64": "x64", "amd64": "x64", "aarch64": "aarch64", "arm64": "aarch64"}.get(machine)
    if not arch:
        print(f"[jdk] skipped: unsupported architecture {machine}")
        return
    started = time.monotonic()
    api = (
        f"https://api.adoptium.net/v3/assets/feature_releases/{JDK_FEATURE}/ga?architecture={arch}"
        "&image_type=jdk&jvm_impl=hotspot&os=linux&vendor=eclipse&page_size=1&sort_order=DESC"
    )
    request = urllib.request.Request(api, headers={"User-Agent": "codeleaf-build"})
    with urllib.request.urlopen(request, timeout=60) as response:
        release = json.load(response)[0]
    package = release["binaries"][0]["package"]
    print(f"[jdk] {release.get('release_name')} ({package['size'] // (1 << 20)} MB)")
    with tempfile.TemporaryDirectory() as scratch:
        archive = Path(scratch) / package["name"]
        digest = hashlib.sha256()
        download = urllib.request.Request(package["link"], headers={"User-Agent": "codeleaf-build"})
        with urllib.request.urlopen(download, timeout=300) as response, archive.open("wb") as handle:
            for chunk in iter(lambda: response.read(1 << 20), b""):
                digest.update(chunk)
                handle.write(chunk)
        if digest.hexdigest() != package["checksum"]:
            raise RuntimeError("JDK checksum mismatch")
        with tarfile.open(archive) as tar:
            try:
                tar.extractall(scratch, filter="data")
            except TypeError:
                tar.extractall(scratch)
        jdk = next(p for p in Path(scratch).iterdir() if p.is_dir() and (p / "bin" / "jlink").is_file())
        shutil.rmtree(target, ignore_errors=True)
        base = [str(jdk / "bin" / "jlink"), "--add-modules", JDK_MODULES, "--strip-debug",
                "--no-header-files", "--no-man-pages", "--compress=zip-9", "--output", str(target)]
        # A CDS archive speeds JVM start by ~0.3 s but adds ~25 MB; the warm
        # servers make start-up rare, so it is opt-in.
        if os.getenv("CODELEAF_JDK_CDS") == "1" and subprocess.run(base + ["--generate-cds-archive"]).returncode == 0:
            pass
        else:
            shutil.rmtree(target, ignore_errors=True)
            subprocess.run(base, check=True)
    # jlink links license files between modules; bundlers may drop symlinks.
    for path in list(target.rglob("*")):
        if path.is_symlink():
            resolved = path.resolve()
            path.unlink()
            if resolved.is_file():
                shutil.copyfile(resolved, path)
    shutil.rmtree(server_dir, ignore_errors=True)
    server_dir.mkdir(parents=True)
    subprocess.run([str(target / "bin" / "javac"), "-encoding", "UTF-8", "-d", str(server_dir), str(server_source)], check=True)
    # The runtime only uses these classes when they match the current source.
    (server_dir / "source.sha").write_text(hashlib.sha256(server_source.read_bytes()).hexdigest()[:16], encoding="utf-8")
    smoke = subprocess.run(
        [str(target / "bin" / "java"), "-XX:+UseSerialGC", "-cp", str(server_dir), "CodeLeafJavaServer", "--warmup-exit"],
        timeout=180,
    )
    if smoke.returncode != 0:
        raise RuntimeError(f"Java server smoke test failed (exit {smoke.returncode})")
    size = sum(p.stat().st_size for p in target.rglob("*") if p.is_file()) // (1 << 20)
    print(f"[jdk] ready: {size} MB in {time.monotonic() - started:.1f}s")
    record("jdk", "ok", release=release.get("release_name"), sizeMB=size, seconds=round(time.monotonic() - started, 1))


def main(selected: list[str]) -> int:
    import atexit

    atexit.register(write_report)
    started = time.monotonic()
    if not selected or "jdk" in selected:
        try:
            build_jdk()
        except Exception as exc:  # Java then uses the WebAssembly runtime
            print(f"[jdk] skipped: {type(exc).__name__}: {exc}")
            record("jdk", "failed", error=f"{type(exc).__name__}: {exc}"[:500])
        selected = [name for name in selected if name != "jdk"]
        if not selected and sys.argv[1:] == ["jdk"]:
            enforce_budget()
            report_sizes()
            return 0
    try:
        ensure_packages()
        sys.path.insert(0, str(ROOT))
        import wasmtime
        from codeleaf.services.execution.infrastructure.sandbox import wasi
        from codeleaf.services.execution.infrastructure.sandbox.modules import ZSTD_WINDOW_LOG, artifact_key
        from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths

        paths = RuntimePaths.from_environ()
        config = wasi.make_config()
        if platform.machine().lower() in {"x86_64", "amd64"}:
            # An explicit target stops Cranelift from using every feature of
            # the build machine's CPU; enable only x86-64-v2, which every
            # server CPU has, so function hosts can always load the artifacts.
            try:
                config.target = "x86_64-unknown-linux-gnu"
                for flag in PORTABLE_ENABLE:
                    config.cranelift_flag_enable(flag)
                REPORT["isa"] = "x86-64-v2 (explicit target)"
            except Exception as exc:
                config = wasi.make_config()
                for flag in PORTABLE_DISABLE:
                    try:
                        config.cranelift_flag_set(flag, "false")
                    except Exception:
                        pass
                REPORT["isa"] = f"host minus AVX-512 ({exc})"
        engine = wasmtime.Engine(config)
        out_dir = Path(os.getenv("CODELEAF_PRECOMPILED_DIR") or paths.precompiled_dir)
        out_dir.mkdir(parents=True, exist_ok=True)

        with tempfile.TemporaryDirectory() as scratch:
            # The runtime keys Python by the extracted python.wasm, and clang/lld
            # by their shipped .wasm.gz files; mirror that here.
            python_wasm = Path(scratch) / "python.wasm"
            with zipfile.ZipFile(paths.runtime_dir / "python" / "python-3.14.9-wasi_sdk-24.zip") as archive:
                name = next(n for n in archive.namelist() if n.endswith("python.wasm"))
                python_wasm.write_bytes(archive.read(name))
            clang_gz = paths.runtime_dir / "clang" / "clang.wasm.gz"
            lld_gz = paths.runtime_dir / "clang" / "lld.wasm.gz"
            jobs = {
                "python": (python_wasm, python_wasm.read_bytes),
                "clang": (clang_gz, lambda: gzip.decompress(clang_gz.read_bytes())),
                "lld": (lld_gz, lambda: gzip.decompress(lld_gz.read_bytes())),
            }
            from concurrent.futures import ThreadPoolExecutor

            # Each instance unpacks an artifact once, on its first run of the language, so the
            # format matters twice. zstd -19 is a quarter smaller than gzip (clang + wasm-ld:
            # 59 MB, not 77 MB) and unpacks in half the CPU; xz unpacks many times slower.
            # The size decides how the function is packed: above 225 MB Vercel leaves the Python
            # packages out of the bundle and every cold start downloads and installs them.
            zstd = zstd_codec()
            suffix = ".cwasm.zst" if zstd else ".cwasm.gz"

            def pack(name: str, blob: bytes, target: Path) -> str:
                t = time.monotonic()
                if zstd:
                    parameter = zstd.CompressionParameter
                    target.write_bytes(zstd.compress(blob, options={
                        parameter.compression_level: 19, parameter.window_log: ZSTD_WINDOW_LOG,
                        parameter.enable_long_distance_matching: 1}))
                else:
                    target.write_bytes(gzip.compress(blob, compresslevel=6))
                return f"[precompile] {name}: {target.name} ({target.stat().st_size / (1 << 20):.1f} MB, {time.monotonic() - t:.0f}s)"

            with ThreadPoolExecutor(max_workers=3) as pool:
                futures = []
                for name in selected or list(jobs):
                    source, read = jobs[name]
                    t = time.monotonic()
                    blob = wasmtime.Module(engine, read()).serialize()
                    print(f"[precompile] {name}: compiled {len(blob) >> 20} MB in {time.monotonic() - t:.1f}s")
                    target = out_dir / f"{artifact_key(name, source, paths.precompiled_dir)}{suffix}"
                    futures.append(pool.submit(pack, name, blob, target))
                for future in futures:
                    print(future.result())
    except Exception as exc:  # never fail the deployment over an optimization
        import traceback

        print(f"[precompile] skipped: {type(exc).__name__}: {exc}")
        record("precompile", "failed", error=f"{type(exc).__name__}: {exc}"[:500], trace=traceback.format_exc()[-1500:])
        return 0
    record("precompile", "ok", seconds=round(time.monotonic() - started, 1))
    print(f"[precompile] done in {time.monotonic() - started:.1f}s")
    drop_wasm_sources()
    enforce_budget()
    report_sizes()
    return 0


def drop_wasm_sources() -> None:
    """With precompiled clang/wasm-ld present, their .wasm.gz sources (23 MB)
    are only a last-resort compile path; keep them out of the bundle and
    record the artifact names so the runtime can still find them.

    Deletes files, so it only runs inside Vercel's build container (never
    in a developer's working copy)."""
    if os.getenv("VERCEL") != "1":
        return
    sys.path.insert(0, str(ROOT))
    from codeleaf.services.execution.infrastructure.sandbox.modules import ARTIFACT_SUFFIXES, artifact_key
    from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths

    paths = RuntimePaths.from_environ()
    out_dir = paths.precompiled_dir
    sources = {"clang": paths.runtime_dir / "clang" / "clang.wasm.gz", "lld": paths.runtime_dir / "clang" / "lld.wasm.gz"}
    manifest = {}
    for name, source in sources.items():
        if not source.is_file():
            continue
        key = artifact_key(name, source, out_dir)
        if any((out_dir / f"{key}{suffix}").is_file() for suffix in ARTIFACT_SUFFIXES):
            manifest[name] = key
    if os.getenv("CODELEAF_KEEP_WASM_SOURCES") == "1" or set(manifest) != set(sources):
        return
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    for source in sources.values():
        source.unlink()
    print("[size] precompiled clang/wasm-ld present: left their WebAssembly sources out of the bundle")
    REPORT["droppedSources"] = sorted(sources)


def _size_mb(path: Path) -> float:
    if path.is_file():
        return path.stat().st_size / (1 << 20)
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file()) / (1 << 20)


def bundled_runtime_mb() -> float:
    runtime = ROOT / "runtimes"
    return sum(_size_mb(child) for child in runtime.iterdir() if child.name not in {"teavm"})


def enforce_budget() -> None:
    """Drop optional artifacts, least valuable first, if over the size budget."""
    runtime = ROOT / "runtimes"
    optional = [
        ("JDK class-data-sharing archives", list((runtime / "jdk").rglob("*.jsa"))),
        ("precompiled wasm-ld", list((runtime / "precompiled").glob("lld-*"))),
        ("precompiled clang", list((runtime / "precompiled").glob("clang-*"))),
    ]
    for label, paths in optional:
        if bundled_runtime_mb() <= RUNTIME_BUDGET_MB:
            return
        for path in paths:
            path.unlink(missing_ok=True)
        if paths:
            print(f"[size] over the {RUNTIME_BUDGET_MB:.0f} MB budget: removed {label}")
            REPORT.setdefault("removedForSize", []).append(label)
    if bundled_runtime_mb() > RUNTIME_BUDGET_MB:
        print(f"[size] WARNING: runtimes still {bundled_runtime_mb():.0f} MB (budget {RUNTIME_BUDGET_MB:.0f} MB)")


def report_sizes() -> None:
    """Print what the runtimes add to the function bundle."""
    runtime = ROOT / "runtimes"
    total = 0
    for child in sorted(runtime.iterdir()):
        size = sum(p.stat().st_size for p in child.rglob("*") if p.is_file()) if child.is_dir() else child.stat().st_size
        total += size
        print(f"[size] runtimes/{child.name}: {size / (1 << 20):.0f} MB")
    print(f"[size] runtimes total: {total / (1 << 20):.0f} MB")


STEPS = ("jdk", "python", "clang", "lld")


if __name__ == "__main__":
    unknown = [arg for arg in sys.argv[1:] if arg not in STEPS]
    if unknown:
        print(f"usage: precompile_runtimes.py [{' | '.join(STEPS)} ...]  (no argument: all steps)")
        sys.exit(0 if set(unknown) <= {"-h", "--help"} else 2)
    sys.exit(main(sys.argv[1:]))
