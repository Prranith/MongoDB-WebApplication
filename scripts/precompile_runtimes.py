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

The artifacts are named by ``services.compiler.sandbox.wasi.cache_key``. A
function host whose CPU cannot use an artifact ignores it and compiles the
module itself, so this step can only make cold starts faster, never break
execution. Failures are reported but never fail the deployment.

Usage: python3 scripts/precompile_runtimes.py [python] [clang] [lld] [jdk]
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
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
WASMTIME_VERSION = "51.0.0"  # keep equal to requirements.txt
# Features newer than AVX2 vary between server CPUs; leaving them out keeps the
# artifacts loadable on any x86-64 host the functions may land on.
PORTABLE_DISABLE = [
    "has_avx512f", "has_avx512dq", "has_avx512vl", "has_avx512vbmi", "has_avx512bitalg",
]


def ensure_wasmtime() -> None:
    try:
        import wasmtime  # noqa: F401
        return
    except ImportError:
        pass
    target = Path(tempfile.gettempdir()) / "codeleaf-build-deps"
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
         "--target", str(target), f"wasmtime=={WASMTIME_VERSION}"],
        check=True,
    )
    sys.path.insert(0, str(target))


JDK_FEATURE = os.getenv("CODELEAF_JDK_VERSION", "25")  # current LTS
JDK_MODULES = "java.base,java.compiler,jdk.compiler,java.logging,java.xml,java.sql"


def build_jdk() -> None:
    """Download Temurin, jlink a small runtime with javac, build the server."""
    runtime = ROOT / "runtimes"
    target = runtime / "jdk"
    server_dir = runtime / "jdk-server"
    server_source = ROOT / "services" / "compiler" / "sandbox" / "java" / "CodeLeafJavaServer.java"
    if sys.platform != "linux":
        print("[jdk] skipped: the bundled JDK is built on Linux only")
        return
    if (target / "bin" / "java").is_file() and (server_dir / "CodeLeafJavaServer.class").is_file():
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
                "--no-header-files", "--no-man-pages", "--compress=zip-6", "--output", str(target)]
        if subprocess.run(base + ["--generate-cds-archive"]).returncode != 0:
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
    smoke = subprocess.run(
        [str(target / "bin" / "java"), "-XX:+UseSerialGC", "-cp", str(server_dir), "CodeLeafJavaServer", "--warmup-exit"],
        timeout=180,
    )
    if smoke.returncode != 0:
        raise RuntimeError(f"Java server smoke test failed (exit {smoke.returncode})")
    size = sum(p.stat().st_size for p in target.rglob("*") if p.is_file()) // (1 << 20)
    print(f"[jdk] ready: {size} MB in {time.monotonic() - started:.1f}s")


def main(selected: list[str]) -> int:
    started = time.monotonic()
    if not selected or "jdk" in selected:
        try:
            build_jdk()
        except Exception as exc:  # Java then uses the WebAssembly runtime
            print(f"[jdk] skipped: {type(exc).__name__}: {exc}")
        selected = [name for name in selected if name != "jdk"]
        if not selected and sys.argv[1:] == ["jdk"]:
            return 0
    try:
        ensure_wasmtime()
        sys.path.insert(0, str(ROOT))
        import wasmtime
        from services.compiler.sandbox import wasi

        config = wasi.make_config()
        if wasi.platform.machine().lower() in {"x86_64", "amd64"}:
            for flag in PORTABLE_DISABLE:
                try:
                    config.cranelift_flag_set(flag, "false")
                except Exception:
                    pass
        engine = wasmtime.Engine(config)
        out_dir = Path(os.getenv("CODELEAF_PRECOMPILED_DIR") or (wasi.RUNTIME_DIR / "precompiled"))
        out_dir.mkdir(parents=True, exist_ok=True)

        with tempfile.TemporaryDirectory() as scratch:
            # The runtime keys Python by the extracted python.wasm, and clang/lld
            # by their shipped .wasm.gz files; mirror that here.
            python_wasm = Path(scratch) / "python.wasm"
            with zipfile.ZipFile(wasi.RUNTIME_DIR / "python" / "python-3.14.9-wasi_sdk-24.zip") as archive:
                name = next(n for n in archive.namelist() if n.endswith("python.wasm"))
                python_wasm.write_bytes(archive.read(name))
            clang_gz = wasi.RUNTIME_DIR / "clang" / "clang.wasm.gz"
            lld_gz = wasi.RUNTIME_DIR / "clang" / "lld.wasm.gz"
            jobs = {
                "python": (python_wasm, python_wasm.read_bytes),
                "clang": (clang_gz, lambda: gzip.decompress(clang_gz.read_bytes())),
                "lld": (lld_gz, lambda: gzip.decompress(lld_gz.read_bytes())),
            }
            for name in selected or list(jobs):
                source, read = jobs[name]
                t = time.monotonic()
                module = wasmtime.Module(engine, read())
                # Gzipped: clang's artifact is ~140 MB raw but ~50 MB packed,
                # which keeps the function under Vercel's size limit. The
                # runtime unpacks it into /tmp once per instance.
                target = out_dir / f"{wasi.cache_key(name, source)}.cwasm.gz"
                with gzip.open(target, "wb", compresslevel=6) as packed:
                    packed.write(module.serialize())
                print(f"[precompile] {name}: {target.name} ({target.stat().st_size // (1 << 20)} MB, {time.monotonic() - t:.1f}s)")
    except Exception as exc:  # never fail the deployment over an optimization
        print(f"[precompile] skipped: {type(exc).__name__}: {exc}")
        return 0
    print(f"[precompile] done in {time.monotonic() - started:.1f}s")
    report_sizes()
    return 0


def report_sizes() -> None:
    """Print what the runtimes add to the function bundle (limit: 500 MB)."""
    runtime = ROOT / "runtimes"
    total = 0
    for child in sorted(runtime.iterdir()):
        size = sum(p.stat().st_size for p in child.rglob("*") if p.is_file()) if child.is_dir() else child.stat().st_size
        total += size
        print(f"[size] runtimes/{child.name}: {size / (1 << 20):.0f} MB")
    print(f"[size] runtimes total: {total / (1 << 20):.0f} MB")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
