"""Java on a real JDK inside the Vercel function, with warm servers.

The build (``scripts/precompile_runtimes.py``) puts a jlink-trimmed JDK in
``runtimes/jdk`` and the compiled :file:`CodeLeafJavaServer` (plus a class
data sharing archive) in ``runtimes/jdk-server``. At run time this module
keeps a small pool of warm server JVMs per instance: a request is compiled in
memory with javac and every test case runs inside the warm JVM, so a typical
submission takes a fraction of a second instead of a JVM start per case.

Isolation (Linux): each server is started through ``seccomp_exec.py`` with an
empty environment, so a program cannot open sockets, start processes,
signal or ptrace other processes; the parent marks itself non-dumpable so its
environment (where the function's secrets live) cannot be read via /proc.
On other platforms (local development) only the environment is scrubbed.
"""

from __future__ import annotations

import base64
import os
import platform
import queue
import re
import shutil
import stat
import subprocess
import sys
import threading
import time
from pathlib import Path

from .common import SandboxOutcome, case_text, env_float, join_err, make_result, output_limit, report, run_timeout
from .wasi import CACHE_ROOT, RUNTIME_DIR, SandboxUnavailable

SERVER_SOURCE = Path(__file__).with_name("java") / "CodeLeafJavaServer.java"
SECCOMP_LAUNCHER = Path(__file__).with_name("seccomp_exec.py")
MAX_SERVERS = max(1, int(os.getenv("CODELEAF_JAVA_SERVERS", "2")))
REQUESTS_PER_SERVER = 200  # recycle eventually to bound heap growth
_pool_lock = threading.Lock()
_pool_ready = threading.Condition(_pool_lock)
_idle: list = []
_running = 0
_setup_lock = threading.Lock()
_setup: dict = {}
# Set when this host refuses seccomp filters; servers then run with the
# bytecode verifier as the isolation layer (it is enforced in every mode).
_seccomp_failure: str | None = None


def isolation_mode() -> str:
    if sys.platform != "linux":
        return "bytecode verifier (seccomp: not Linux)"
    if _seccomp_failure:
        return f"bytecode verifier (seccomp unavailable: {_seccomp_failure})"
    return "seccomp + bytecode verifier"


# ── JDK discovery and preparation ───────────────────────────────────────

def _jdk_home() -> Path | None:
    configured = os.getenv("CODELEAF_JDK_HOME")
    candidates = [Path(configured)] if configured else []
    candidates.append(RUNTIME_DIR / "jdk")
    for home in candidates:
        java = home / "bin" / ("java.exe" if os.name == "nt" else "java")
        if java.is_file():
            return home
    return None


def available() -> bool:
    return _jdk_home() is not None


def _executable_copy(home: Path) -> Path:
    """Vercel may bundle files without the executable bit; copy to /tmp if so."""
    java = home / "bin" / ("java.exe" if os.name == "nt" else "java")
    if os.name == "nt" or os.access(java, os.X_OK):
        return home
    target = CACHE_ROOT / "jdk"
    marker = target / ".complete"
    if not marker.is_file():
        shutil.rmtree(target, ignore_errors=True)
        shutil.copytree(home, target, symlinks=False)
        for folder in (target / "bin", target / "lib"):
            for path in folder.rglob("*"):
                if path.is_file() and (folder.name == "bin" or path.name in {"jspawnhelper", "jexec"}):
                    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        marker.write_text("ok", encoding="utf-8")
    return target


def server_source_digest() -> str:
    import hashlib

    return hashlib.sha256(SERVER_SOURCE.read_bytes()).hexdigest()[:16]


def _server_classes(home: Path) -> tuple[Path, Path | None]:
    """Return (classpath dir, CDS archive or None), compiling the server if needed.

    Compiled classes are only used when they were built from the current
    source (the server enforces the bytecode verifier, so a stale build is a
    security problem, not just a stale feature).
    """
    digest = server_source_digest()
    shipped = RUNTIME_DIR / "jdk-server"
    marker = shipped / "source.sha"
    if (shipped / "CodeLeafJavaServer.class").is_file() and marker.is_file() and marker.read_text(encoding="utf-8").strip() == digest:
        archive = shipped / "server.jsa"
        return shipped, archive if archive.is_file() else None
    target = CACHE_ROOT / f"jdk-server-{digest}"
    if not (target / "CodeLeafJavaServer.class").is_file():
        target.mkdir(parents=True, exist_ok=True)
        javac = home / "bin" / ("javac.exe" if os.name == "nt" else "javac")
        compiled = subprocess.run(
            [str(javac), "-encoding", "UTF-8", "-d", str(target), str(SERVER_SOURCE)],
            capture_output=True, text=True, timeout=120,
        )
        if compiled.returncode != 0:
            raise SandboxUnavailable(f"could not build the Java server: {compiled.stderr[-400:]}")
    return target, None


def _prepare() -> dict:
    if _setup:
        return _setup
    with _setup_lock:
        if _setup:
            return _setup
        home = _jdk_home()
        if home is None:
            raise SandboxUnavailable("no JDK is bundled with this deployment")
        home = _executable_copy(home)
        classes, archive = _server_classes(home)
        _protect_parent()
        _setup.update({"home": home, "classes": classes, "archive": archive})
        return _setup


def _protect_parent() -> None:
    """Make /proc/<this pid>/environ, mem, ... unreadable to child programs."""
    if sys.platform != "linux":
        return
    try:
        import ctypes

        libc = ctypes.CDLL(None, use_errno=True)
        libc.prctl(4, 0, 0, 0, 0)  # PR_SET_DUMPABLE = 0
    except Exception:
        pass


# ── Server processes ────────────────────────────────────────────────────

def _java_command(setup: dict) -> list:
    home = setup["home"]
    java = home / "bin" / ("java.exe" if os.name == "nt" else "java")
    command = [
        str(java),
        "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1" if os.getenv("CODELEAF_JAVA_C1_ONLY") == "1" else "-XX:+TieredCompilation",
        "-Xms32m", f"-Xmx{os.getenv('CODELEAF_JAVA_HEAP', '512m')}", "-XX:MaxMetaspaceSize=256m",
        "-XX:-UsePerfData", "-XX:+DisableAttachMechanism", "-Xshare:auto",
        "-Djava.awt.headless=true", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8",
        "-Duser.language=en", "-Duser.country=US", "-Dline.separator=\n",
    ]
    if setup.get("archive"):
        command.append(f"-XX:SharedArchiveFile={setup['archive']}")
    command += ["-cp", str(setup["classes"]), "CodeLeafJavaServer"]
    return command


def _sandboxed(command: list) -> tuple[list, bool]:
    sandboxed = sys.platform == "linux" and not _seccomp_failure
    if sandboxed:
        command = [sys.executable, "-I", "-S", str(SECCOMP_LAUNCHER)] + command
    return command, sandboxed


def _java_env(home: Path, workdir: Path) -> dict:
    env = {"PATH": str(home / "bin"), "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "HOME": str(workdir), "TMPDIR": str(workdir)}
    if os.name == "nt":
        env.update({key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP") if key in os.environ})
    return env


LIVE_RUNNING_MARKER = b"\x01CODELEAF_RUNNING\x01"


def live_process(code: str, file_name: str = "Main.java"):
    """Start one Java program attached to pipes (live terminal). Returns (process, workdir).

    Same JDK, flags, bytecode verifier and (on Linux) seccomp filter as the
    warm servers; the program reads the pipe as System.in and its output is
    unbuffered. A marker on stderr says when compiling ends and it starts.
    """
    setup = _prepare()
    name = Path(str(file_name or "Main.java")).name
    if not name.endswith(".java") or not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*\.java", name):
        name = "Main.java"
    workdir = Path(os.path.join(str(CACHE_ROOT), "java-work", f"live{os.getpid()}-{time.monotonic_ns()}"))
    workdir.mkdir(parents=True, exist_ok=True)
    source = workdir / name
    source.write_text(str(code or ""), encoding="utf-8")
    command, _ = _sandboxed(_java_command(setup) + ["--live", str(source)])
    process = subprocess.Popen(
        command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        cwd=str(workdir), env=_java_env(setup["home"], workdir), start_new_session=os.name != "nt",
    )
    return process, workdir


class _Server:
    def __init__(self, setup: dict):
        home = setup["home"]
        command, self.sandboxed = _sandboxed(_java_command(setup))
        self.workdir = Path(os.path.join(str(CACHE_ROOT), "java-work", f"s{os.getpid()}-{time.monotonic_ns()}"))
        self.workdir.mkdir(parents=True, exist_ok=True)
        env = _java_env(home, self.workdir)
        self.stderr_path = self.workdir / "server.stderr"
        self._stderr = open(self.stderr_path, "wb")
        self.process = subprocess.Popen(
            command,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self._stderr,
            cwd=str(self.workdir), env=env,
            start_new_session=os.name != "nt",
        )
        self.lines: "queue.Queue[str | None]" = queue.Queue()
        self.requests = 0
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        try:
            for raw in self.process.stdout:
                self.lines.put(raw.decode("utf-8", "replace").rstrip("\n").rstrip("\r"))
        finally:
            self.lines.put(None)

    def wait_ready(self, timeout: float) -> None:
        deadline = time.monotonic() + timeout
        while True:
            line = self.read(max(0.05, deadline - time.monotonic()))
            if line == "READY":
                return
            if line is None or line == "timeout":
                code = self.process.poll()
                detail = self.stderr_tail()
                self.kill()
                if code == 97:
                    raise SandboxUnavailable(f"the Linux sandbox (seccomp) could not be installed: {detail}")
                raise SandboxUnavailable("the Java server did not start" + (" in time" if line == "timeout" else f" (exit {code})") + (f": {detail}" if detail else ""))

    def stderr_tail(self) -> str:
        try:
            self._stderr.flush()
            return self.stderr_path.read_bytes()[-600:].decode("utf-8", "replace").strip()
        except OSError:
            return ""

    def read(self, timeout: float):
        try:
            return self.lines.get(timeout=max(0.01, timeout))
        except queue.Empty:
            return "timeout"

    def send(self, payload: str) -> None:
        self.process.stdin.write(payload.encode("utf-8"))
        self.process.stdin.flush()

    def alive(self) -> bool:
        return self.process.poll() is None

    def kill(self) -> None:
        try:
            if os.name != "nt":
                os.killpg(self.process.pid, 9)
            else:
                self.process.kill()
        except Exception:
            try:
                self.process.kill()
            except Exception:
                pass
        try:
            self.process.wait(timeout=5)
        except Exception:
            pass
        try:
            self._stderr.close()
        except Exception:
            pass
        shutil.rmtree(self.workdir, ignore_errors=True)


def _acquire(startup_budget: float) -> _Server:
    global _running
    setup = _prepare()
    with _pool_ready:
        while True:
            while _idle:
                server = _idle.pop()
                if server.alive():
                    return server
                _running -= 1
            if _running < MAX_SERVERS:
                _running += 1
                break
            if not _pool_ready.wait(timeout=startup_budget):
                raise SandboxUnavailable("all Java servers are busy")
    try:
        server = _Server(setup)
        try:
            server.wait_ready(startup_budget)
        except SandboxUnavailable as exc:
            if not server.sandboxed or "seccomp" not in str(exc):
                raise
            global _seccomp_failure
            _seccomp_failure = str(exc).split(": ", 1)[-1][:200] or "refused by the host"
            server = _Server(setup)
            server.wait_ready(startup_budget)
        return server
    except Exception:
        with _pool_ready:
            _running -= 1
            _pool_ready.notify()
        raise


def _release(server: _Server, healthy: bool) -> None:
    global _running
    if healthy and server.alive() and server.requests < REQUESTS_PER_SERVER:
        with _pool_ready:
            _idle.append(server)
            _pool_ready.notify()
        return
    server.kill()
    with _pool_ready:
        _running -= 1
        _pool_ready.notify()


def prewarm() -> None:
    """Start one warm server in the background so the first run is fast."""
    if not available():
        return
    try:
        _release(_acquire(env_float("CODE_COMPILE_TIMEOUT_SECONDS", 25.0) + 20), True)
    except Exception:
        pass


# ── Requests ────────────────────────────────────────────────────────────

def _b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def _unb64(text: str) -> str:
    return base64.b64decode(text.encode("ascii")).decode("utf-8", "replace")


def _request(files: dict, stdins: list, timeout: float, limit: int, trusted: bool = False) -> str:
    lines = ["REQ"] + (["TRUSTED"] if trusted else [])
    lines += [f"FILE {name} {_b64(source)}" for name, source in files.items()]
    lines += [f"TIMEOUT {int(timeout * 1000)}", f"LIMIT {limit}"]
    lines += [f"STDIN {_b64(value)}" for value in stdins]
    lines.append("END")
    return "\n".join(lines) + "\n"


def _format_diagnostics(diagnostics: list, files: dict) -> str:
    out = []
    for kind, line, column, name, message in diagnostics:
        label = "error" if kind == "ERROR" else kind.lower()
        out.append(f"{name}:{line or '?'}: {label}: {message}")
        source = files.get(name)
        if source and line:
            rows = source.splitlines()
            if line <= len(rows):
                out.append(rows[line - 1])
                if column:
                    out.append(" " * (column - 1) + "^")
    errors = sum(1 for d in diagnostics if d[0] == "ERROR")
    if errors:
        out.append(f"{errors} error{'s' if errors != 1 else ''}")
    return "\n".join(out) or "Java compilation failed."


def run(code: str, stdins: list[str], file_name: str, _trusted: bool = False) -> SandboxOutcome:
    """Compile once and run every input on a warm JVM."""
    timeout = run_timeout()
    limit = output_limit()
    startup_budget = env_float("CODE_COMPILE_TIMEOUT_SECONDS", 25.0)
    deadline = time.monotonic() + env_float("CODE_BATCH_BUDGET_SECONDS", 35.0)
    files = {file_name: str(code or "")}
    results: list = [None] * len(stdins)
    pending = list(range(len(stdins)))
    total = len(stdins)

    while pending:
        if time.monotonic() >= deadline:
            for index in pending:
                results[index] = make_result("", "Not run: this request's execution time budget was used up by earlier test cases.", 124)
            break
        warm = bool(_idle)
        report(8, "Starting the Java runtime" if not warm else "Using a warm Java runtime", "OpenJDK (javac + JVM) on the CodeLeaf server", "prepare")
        server = _acquire(startup_budget)
        healthy = False
        try:
            server.requests += 1
            server.send(_request(files, [stdins[i] for i in pending], timeout, limit, _trusted))
            diagnostics = []
            batch = list(pending)
            position = 0
            compile_wait = startup_budget
            while True:
                line = server.read(compile_wait if position == 0 else timeout + 3.0)
                if line == "timeout":
                    server.kill()
                    if position < len(batch):
                        results[batch[position]] = make_result("", f"Time limit exceeded: the program ran longer than {timeout:g} seconds.", 124)
                        pending = batch[position + 1:]
                    break
                if line is None:
                    # The JVM ended: System.exit(n) from the program (an EXITED
                    # line carried its output) or a crash.
                    code = server.process.wait(timeout=5)
                    if position < len(batch) and results[batch[position]] is None:
                        results[batch[position]] = make_result("", f"The Java runtime stopped unexpectedly (exit {code}).", code or 1)
                    pending = batch[position + 1:]
                    break
                kind, _, rest = line.partition(" ")
                if kind == "STAGE":
                    if rest == "compile":
                        report(22, f"Compiling {file_name}", "javac (in memory)", "compile")
                    elif rest.startswith("run"):
                        index = int(rest.split()[1])
                        report(45 + 50 * index / total if total else 45, f"Running {case_text(batch[index], total)}", "java (warm JVM)", "run")
                elif kind == "DIAG":
                    parts = _fields(rest, 5)
                    diagnostics.append((parts[0], int(parts[1] or 0), int(parts[2] or 0), parts[3], _unb64(parts[4])))
                elif kind == "COMPILE_ERROR":
                    text = _format_diagnostics(diagnostics, files)
                    if _missing_module(text):
                        return SandboxOutcome(fallback_reason="the program uses a Java module that is not bundled (for example java.awt or java.sql)")
                    healthy = server.alive()
                    _drain_until_done(server)
                    return SandboxOutcome(results=[make_result("", text, 1) for _ in stdins])
                elif kind == "RESTRICTED":
                    healthy = server.alive()
                    _drain_until_done(server)
                    return SandboxOutcome(fallback_reason=f"the program uses an API that is not allowed in the built-in sandbox ({_unb64(rest)})")
                elif kind == "COMPILED":
                    report(40, "Compiled", f"main class {rest}", "load")
                elif kind == "CASE":
                    index, exit_code, flags, out_b64, err_b64 = _fields(rest, 5)
                    case = batch[int(index)]
                    stderr = _unb64(err_b64)
                    if "T" in flags:
                        stderr = join_err(stderr, f"Time limit exceeded: the program ran longer than {timeout:g} seconds.")
                    if "L" in flags:
                        stderr = join_err(stderr, "Output limit exceeded: the program output was truncated.")
                    results[case] = make_result(_unb64(out_b64), stderr, int(exit_code))
                    position = int(index) + 1
                    if "T" in flags:
                        pending = batch[position:]
                        break
                elif kind == "EXITED":
                    index, flags, out_b64, err_b64 = _fields(rest, 4)
                    case = batch[int(index)]
                    code = server.process.wait(timeout=5)
                    stderr = _unb64(err_b64)
                    if "L" in flags:
                        stderr = join_err(stderr, "Output limit exceeded: the program output was truncated.")
                    results[case] = make_result(_unb64(out_b64), stderr, code)
                    position = int(index) + 1
                    pending = batch[position:]
                    break
                elif kind == "DONE":
                    healthy = rest != "recycle"
                    pending = batch[position:] if position < len(batch) else []
                    break
        except (OSError, ValueError) as exc:
            server.kill()
            raise SandboxUnavailable(f"Java server communication failed: {exc}") from exc
        finally:
            _release(server, healthy)
    return SandboxOutcome(results=results)


def _fields(text: str, count: int) -> list:
    """Split a protocol line; Base64 fields may be empty, so pad missing ones."""
    parts = text.strip(" ").split(" ")
    parts = [part for part in parts if part != ""] if len(parts) > count else parts
    return (parts + [""] * count)[:count]


def _drain_until_done(server: _Server) -> None:
    for _ in range(5):
        line = server.read(5.0)
        if line in (None, "timeout") or line.startswith("DONE"):
            return


def _missing_module(diagnostics: str) -> bool:
    return any(
        f"package {name}" in diagnostics and "does not exist" in diagnostics
        for name in ("java.awt", "javax.swing", "java.applet", "javax.imageio", "java.rmi", "java.net.http", "javax.script",
                     "java.sql", "javax.sql", "javax.xml", "org.w3c.dom", "org.xml.sax", "java.beans", "javax.sound")
    )
