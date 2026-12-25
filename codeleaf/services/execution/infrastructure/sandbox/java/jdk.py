"""The bundled JDK and one warm ``CodeLeafJavaServer`` process.

The build (``scripts/precompile_runtimes.py``) puts a jlink-trimmed JDK in
``runtimes/jdk`` and the compiled server (plus an optional CDS archive) in
``runtimes/jdk-server``. Shipped server classes are used only when built from
the current source: the server enforces the bytecode verifier, so a stale
build would be a security problem, not just a stale feature.

Isolation (Linux): each server starts through ``seccomp_exec.py`` with an
empty environment (no sockets, no process creation, no signalling or
ptrace of other processes) and the parent marks itself non-dumpable so its
environment cannot be read via /proc. Elsewhere only the environment is
scrubbed; the bytecode verifier applies everywhere.
"""

from __future__ import annotations

import hashlib
import os
import queue
import shutil
import stat
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from codeleaf.services.execution.domain.errors import RuntimeUnavailable, UnavailableReason
from codeleaf.services.execution.infrastructure.sandbox.java.protocol import TIMEOUT
from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths

HERE = Path(__file__).resolve().parent
SERVER_SOURCE = HERE / "CodeLeafJavaServer.java"
SECCOMP_LAUNCHER = HERE / "seccomp_exec.py"
SECCOMP_FAILED_EXIT = 97
_EXE = ".exe" if os.name == "nt" else ""


def server_source_digest() -> str:
    return hashlib.sha256(SERVER_SOURCE.read_bytes()).hexdigest()[:16]


@dataclass(frozen=True)
class ServerSetup:
    home: Path
    classes: Path
    archive: Path | None


@dataclass(frozen=True)
class ServerOptions:
    heap: str = "512m"
    c1_only: bool = False


class JdkInstallation:
    """Finds the JDK and prepares server classes once per instance."""

    def __init__(self, paths: RuntimePaths, *, configured_home: str = "") -> None:
        self._paths = paths
        self._configured = configured_home
        self._lock = threading.Lock()
        self._setup: ServerSetup | None = None

    def home(self) -> Path | None:
        candidates = ([Path(self._configured)] if self._configured else []) + [self._paths.runtime_dir / "jdk"]
        return next((home for home in candidates if (home / "bin" / f"java{_EXE}").is_file()), None)

    def available(self) -> bool:
        return self.home() is not None

    def release(self) -> str:
        home = self.home()
        if home is None:
            return ""
        try:
            for line in (home / "release").read_text(encoding="utf-8").splitlines():
                if line.startswith("JAVA_RUNTIME_VERSION="):
                    return line.split("=", 1)[1].strip('"')
        except OSError:
            pass
        return "unknown"

    def setup(self) -> ServerSetup:
        if self._setup is not None:
            return self._setup
        with self._lock:
            if self._setup is None:
                home = self.home()
                if home is None:
                    raise RuntimeUnavailable(UnavailableReason.MISSING_ASSET, "no JDK is bundled with this deployment")
                home = self._executable_copy(home)
                classes, archive = self._server_classes(home)
                _protect_parent()
                self._setup = ServerSetup(home, classes, archive)
        return self._setup

    def _executable_copy(self, home: Path) -> Path:
        """Bundlers may drop the executable bit; copy the JDK to the cache dir if so."""
        java = home / "bin" / f"java{_EXE}"
        if os.name == "nt" or os.access(java, os.X_OK):
            return home
        target = self._paths.cache_dir / "jdk"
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

    def _server_classes(self, home: Path) -> tuple[Path, Path | None]:
        digest = server_source_digest()
        shipped = self._paths.runtime_dir / "jdk-server"
        marker = shipped / "source.sha"
        if (shipped / "CodeLeafJavaServer.class").is_file() and marker.is_file() \
                and marker.read_text(encoding="utf-8").strip() == digest:
            archive = shipped / "server.jsa"
            return shipped, archive if archive.is_file() else None
        target = self._paths.cache_dir / f"jdk-server-{digest}"
        if not (target / "CodeLeafJavaServer.class").is_file():
            target.mkdir(parents=True, exist_ok=True)
            compiled = subprocess.run(
                [str(home / "bin" / f"javac{_EXE}"), "-encoding", "UTF-8", "-d", str(target), str(SERVER_SOURCE)],
                capture_output=True, text=True, timeout=120)
            if compiled.returncode != 0:
                raise RuntimeUnavailable(UnavailableReason.PREPARE_FAILED, "could not build the Java server")
        return target, None


def _protect_parent() -> None:
    """Make /proc/<this pid>/environ, mem, ... unreadable to child programs."""
    if sys.platform != "linux":
        return
    try:
        import ctypes

        ctypes.CDLL(None, use_errno=True).prctl(4, 0, 0, 0, 0)  # PR_SET_DUMPABLE = 0
    except Exception:  # noqa: BLE001 - best effort hardening
        pass


class JavaServerProcess:
    """One warm server JVM speaking the line protocol (a ``LineChannel``)."""

    def __init__(self, setup: ServerSetup, paths: RuntimePaths, options: ServerOptions, *, sandboxed: bool) -> None:
        java = setup.home / "bin" / f"java{_EXE}"
        command = [
            str(java), "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1" if options.c1_only else "-XX:+TieredCompilation",
            "-Xms32m", f"-Xmx{options.heap}", "-XX:MaxMetaspaceSize=256m", "-XX:-UsePerfData",
            "-XX:+DisableAttachMechanism", "-Xshare:auto", "-Djava.awt.headless=true", "-Dfile.encoding=UTF-8",
            "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8", "-Duser.language=en", "-Duser.country=US",
            "-Dline.separator=\n",
        ]
        if setup.archive:
            command.append(f"-XX:SharedArchiveFile={setup.archive}")
        command += ["-cp", str(setup.classes), "CodeLeafJavaServer"]
        self.sandboxed = sandboxed
        if sandboxed:
            command = [sys.executable, "-I", "-S", str(SECCOMP_LAUNCHER)] + command
        self.workdir = paths.cache_dir / "java-work" / f"s{os.getpid()}-{time.monotonic_ns()}"
        self.workdir.mkdir(parents=True, exist_ok=True)
        env = {"PATH": str(setup.home / "bin"), "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "HOME": str(self.workdir),
               "TMPDIR": str(self.workdir)}
        if os.name == "nt":
            env.update({key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP") if key in os.environ})
        self._stderr_path = self.workdir / "server.stderr"
        self._stderr = self._stderr_path.open("wb")
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self._stderr,
                                        cwd=str(self.workdir), env=env, start_new_session=os.name != "nt")
        self.requests = 0
        self._lines: queue.Queue[str | None] = queue.Queue()
        threading.Thread(target=self._pump, daemon=True, name="codeleaf-jvm-reader").start()

    # LineChannel ------------------------------------------------------------
    def read(self, timeout: float) -> str | None:
        try:
            return self._lines.get(timeout=max(0.01, timeout))
        except queue.Empty:
            return TIMEOUT

    def exit_code(self) -> int:
        try:
            return int(self.process.wait(timeout=5))
        except subprocess.TimeoutExpired:
            self.kill()
            return 1

    def kill(self) -> None:
        try:
            if os.name != "nt":
                os.killpg(self.process.pid, 9)
            else:
                self.process.kill()
        except OSError:
            try:
                self.process.kill()
            except OSError:
                pass
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        try:
            self._stderr.close()
        except OSError:
            pass
        shutil.rmtree(self.workdir, ignore_errors=True)

    # Lifecycle --------------------------------------------------------------
    def send(self, payload: str) -> None:
        assert self.process.stdin is not None
        self.process.stdin.write(payload.encode("utf-8"))
        self.process.stdin.flush()

    def alive(self) -> bool:
        return self.process.poll() is None

    def wait_ready(self, timeout: float) -> None:
        """Wait for READY. Raises ``SeccompRefused`` or ``RuntimeUnavailable``."""
        deadline = time.monotonic() + timeout
        while True:
            line = self.read(max(0.05, deadline - time.monotonic()))
            if line == "READY":
                return
            if line is None or line == TIMEOUT:
                code = self.process.poll()
                detail = self.stderr_tail()
                self.kill()
                if code == SECCOMP_FAILED_EXIT:
                    raise SeccompRefused(detail.split(" ", 1)[-1][:200] or "refused by the host")
                reason = "in time" if line == TIMEOUT else f"(exit {code})"
                raise RuntimeUnavailable(UnavailableReason.CRASHED, f"the Java server did not start {reason}")

    def stderr_tail(self) -> str:
        try:
            self._stderr.flush()
            return self._stderr_path.read_bytes()[-600:].decode("utf-8", "replace").strip()
        except OSError:
            return ""

    def _pump(self) -> None:
        assert self.process.stdout is not None
        try:
            for raw in self.process.stdout:
                self._lines.put(raw.decode("utf-8", "replace").rstrip("\n").rstrip("\r"))
        finally:
            self._lines.put(None)


class SeccompRefused(Exception):
    """This host refuses seccomp filters; servers then rely on the bytecode verifier."""
