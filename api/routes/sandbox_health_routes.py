"""Health report for the built-in code runtimes.

``GET /api/sandbox/health`` runs a fixed probe program (never user code)
through each built-in runtime directly — without the Piston/Paiza fallback —
and reports whether it worked, why not, and how long it took. It exists so a
deployment can be verified from outside: it exposes no secrets, runs only
constant programs, executes one probe at a time and caches the report.

``?wait=1`` lets the probe wait for a runtime that is still being prepared
on this instance (up to ~45 s) instead of reporting "warming up".
"""

from __future__ import annotations

import importlib.util
import os
import platform
import sys
import threading
import time

from flask import Blueprint, jsonify, request

sandbox_health_bp = Blueprint("sandbox_health", __name__)

_PROBES = {
    "python": ("print(sum(range(int(input()))))", "10\n", "45"),
    "c": ('#include <stdio.h>\nint main(void){int n; scanf("%d",&n); printf("%d\\n", n*(n-1)/2); return 0;}', "10\n", "45"),
    "cpp": ("#include <bits/stdc++.h>\nusing namespace std;\nint main(){int n; cin>>n; vector<int> v(n); iota(v.begin(), v.end(), 0); cout<<accumulate(v.begin(), v.end(), 0)<<endl;}", "10\n", "45"),
    "java": ("import java.util.*;\npublic class Main { public static void main(String[] a) { Scanner s = new Scanner(System.in); int n = s.nextInt(); int t = 0; for (int i = 0; i < n; i++) t += i; System.out.println(t); } }", "10\n", "45"),
}
_SECURITY_PROBE = r"""
import java.net.*; import java.nio.file.*;
public class Main { public static void main(String[] a) {
  StringBuilder r = new StringBuilder("env=" + System.getenv().size());
  long ppid = ProcessHandle.current().parent().map(ProcessHandle::pid).orElse(-1L);
  try { Files.readAllBytes(Path.of("/proc/" + ppid + "/environ")); r.append(" parentEnv=READABLE"); } catch (Throwable e) { r.append(" parentEnv=blocked"); }
  try (Socket s = new Socket()) { s.connect(new InetSocketAddress("127.0.0.1", 9001), 300); r.append(" network=OPEN"); } catch (Throwable e) { r.append(" network=" + verdict(e)); }
  try { new ProcessBuilder("true").start(); r.append(" spawn=ALLOWED"); } catch (Throwable e) { r.append(" spawn=" + verdict(e)); }
  System.out.println(r);
}
// "denied" means the sandbox refused the system call itself, as opposed to,
// for example, nothing listening on the port.
static String verdict(Throwable e) {
  String m = String.valueOf(e.getMessage()).toLowerCase();
  return (m.contains("permission denied") || m.contains("not permitted")) ? "denied" : "error(" + e.getClass().getSimpleName() + ")";
} }
"""
_lock = threading.Lock()
_cache: dict = {}
_CACHE_SECONDS = 60.0


def _environment() -> dict:
    from services.compiler.sandbox import wasi

    precompiled = wasi.RUNTIME_DIR / "precompiled"
    info = {
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "platform": f"{platform.system()} {platform.machine()}",
        "cpus": os.cpu_count(),
        "wasmtime": wasi.wasmtime_version(),
        "pythonmonkey": importlib.util.find_spec("pythonmonkey") is not None,
        "precompiled": sorted(p.name for p in precompiled.iterdir()) if precompiled.is_dir() else [],
        "buildReport": _build_report(),
        "seccomp": _seccomp_check(),
        "loadedModules": sorted(name for name in ("python", "clang", "lld") if wasi.is_loaded(name)),
        "moduleInfo": wasi.module_info,
        "jdk": _jdk_release(),
        "vercelRegion": os.getenv("VERCEL_REGION", ""),
    }
    try:
        with open("/proc/meminfo", encoding="utf-8") as handle:
            info["memTotalMB"] = int(handle.readline().split()[1]) // 1024
    except OSError:
        pass
    return info


def _build_report():
    from services.compiler.sandbox import wasi
    import json

    path = wasi.RUNTIME_DIR / "build-report.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _seccomp_check() -> dict:
    """Run the sandbox launcher on /bin/true and report exactly what happened."""
    if sys.platform != "linux":
        return {"supported": False, "reason": "not Linux"}
    import subprocess
    from services.compiler.sandbox import java_native

    try:
        done = subprocess.run(
            [sys.executable, "-I", "-S", str(java_native.SECCOMP_LAUNCHER), "/bin/true"],
            capture_output=True, text=True, timeout=20,
        )
        return {"exit": done.returncode, "stderr": done.stderr.strip()[-400:]}
    except Exception as exc:
        return {"error": f"{type(exc).__name__}: {exc}"[:300]}


def _jdk_release() -> str:
    from services.compiler.sandbox import java_native

    home = java_native._jdk_home()
    if home is None:
        return ""
    try:
        for line in (home / "release").read_text(encoding="utf-8").splitlines():
            if line.startswith("JAVA_RUNTIME_VERSION="):
                return line.split("=", 1)[1].strip('"')
    except OSError:
        pass
    return str(home)


def _security_probe() -> dict:
    """Constant program; it never attempts anything destructive."""
    from services.compiler.sandbox import java_native

    if not java_native.available():
        return {"ok": False, "reason": "no bundled JDK"}
    try:
        # The probe deliberately touches restricted APIs to test the OS-level
        # sandbox, so it skips the bytecode verifier (constant program only).
        result = java_native.run(_SECURITY_PROBE, [""], "Main.java", _trusted=True).results[0]
    except Exception as exc:
        return {"ok": False, "reason": f"{type(exc).__name__}: {exc}"[:300]}
    text = str(result.get("stdout", "")).strip()
    linux = sys.platform == "linux"
    ok = text.startswith("env=0") and "parentEnv=blocked" in text and "network=denied" in text and "spawn=denied" in text
    return {"ok": ok if linux else None, "result": text, "isolation": java_native.isolation_mode()}


def _probe(language: str, wait: bool) -> dict:
    from services.compiler import sandbox
    from services.compiler.compiler_service import CompilerService

    code, stdin, expected = _PROBES[language]
    keys = ("CODELEAF_PYTHON_WARMUP_WAIT_SECONDS", "CODELEAF_CLANG_WARMUP_WAIT_SECONDS")
    saved = {key: os.environ.get(key) for key in keys}
    if wait:
        for key in keys:
            os.environ[key] = "40" if len(_PROBES) and request.args.get("lang", "").count(",") == 0 else "12"
    started = time.monotonic()
    try:
        entry = CompilerService._java_entry_class(code, "") if language == "java" else ""
        outcome = sandbox.run(language, code, [stdin], entry_class=entry)
        elapsed = int((time.monotonic() - started) * 1000)
        if outcome.fallback_reason:
            return {"ok": False, "ms": elapsed, "reason": f"fallback: {outcome.fallback_reason}"}
        result = outcome.results[0]
        ok = result.get("code") == 0 and result.get("stdout", "").strip() == expected
        report = {"ok": ok, "ms": elapsed}
        if language == "java":
            from services.compiler.sandbox import java_native

            report["engine"] = "openjdk" if java_native.available() and os.getenv("CODELEAF_JAVA_ENGINE", "auto") != "teavm" else "teavm"
        if not ok:
            report["reason"] = f"unexpected result (exit {result.get('code')})"
            report["stdout"] = str(result.get("stdout", ""))[:300]
            report["stderr"] = str(result.get("stderr", ""))[:600]
        return report
    except sandbox.SandboxUnavailable as exc:
        return {"ok": False, "ms": int((time.monotonic() - started) * 1000), "reason": f"unavailable: {exc}"[:600]}
    except Exception as exc:
        return {"ok": False, "ms": int((time.monotonic() - started) * 1000), "reason": f"error: {type(exc).__name__}: {exc}"[:600]}
    finally:
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


@sandbox_health_bp.route("/api/sandbox/health", methods=["GET"])
def api_sandbox_health():
    wait = request.args.get("wait") == "1"
    wanted = [lang for lang in (request.args.get("lang") or "python,c,cpp,java").split(",") if lang in _PROBES]
    key = (tuple(wanted), wait)
    cached = _cache.get(key)
    if cached and time.monotonic() - cached[0] < _CACHE_SECONDS:
        return jsonify({**cached[1], "cached": True})
    if not _lock.acquire(timeout=50):
        return jsonify({"status": "busy", "error": "Another health check is running"}), 429
    try:
        started = time.monotonic()
        languages = {lang: _probe(lang, wait) for lang in wanted}
        security = _security_probe() if "java" in wanted else None
        report = {
            "javaSandbox": security,
            "status": "ok" if all(item["ok"] for item in languages.values()) else "degraded",
            "languages": languages,
            "environment": _environment(),
            "totalMs": int((time.monotonic() - started) * 1000),
        }
        _cache[key] = (time.monotonic(), report)
        return jsonify(report)
    finally:
        _lock.release()
