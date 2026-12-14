"""Live terminal: run one program while the user types its input.

A run is a *session*. ``POST /api/sandbox/interactive`` starts it and keeps the
response open, streaming NDJSON events as they happen::

    {"type": "session", "id": "...", "maxSeconds": 50}
    {"type": "status",  "data": "Compiling main.cpp…" | "running"}
    {"type": "out" | "err", "data": "..."}           # program output, live
    {"type": "exit", "code": 0, "durationMs": 1234, "note": "..."}

Input arrives on separate requests (``/interactive/<id>/input``) as
``{seq, kind: "in" | "eof" | "kill", data}``. On Vercel those requests usually
reach a *different* function instance than the one running the program, so
input is put in a small MongoDB mailbox the running instance polls; when it
reaches the same instance (local development) it is handed over directly.

The program reads stdin from a named pipe: a read blocks until the user
presses Enter, exactly like a terminal. ``eof`` (Ctrl+D) closes the pipe;
``kill`` (Ctrl+C) closes it and stops the session.
"""

from __future__ import annotations

import json
import os
import queue
import shutil
import tempfile
import threading
import time
import uuid
from typing import Callable, Optional

from utils.logger import get_logger

log = get_logger(__name__)

COLLECTION = "live_terminal_sessions"
POLL_SECONDS = 0.08
LANGUAGES = {"python", "c", "cpp", "javascript"}
MAX_INPUT_BYTES = 64 * 1024

_local: dict[str, "Session"] = {}
_local_lock = threading.Lock()
_indexed = False


DEFAULT_SECONDS = 60.0
LIMIT_SECONDS = 180.0


def max_seconds(requested=None) -> float:
    """Session budget: the user's setting (default 60 s), never above 180 s.

    vercel.json gives the function 200 s so the stream can finish cleanly.
    """
    try:
        ceiling = min(float(os.getenv("LIVE_TERMINAL_MAX_SECONDS", str(LIMIT_SECONDS))), LIMIT_SECONDS)
    except ValueError:
        ceiling = LIMIT_SECONDS
    try:
        wanted = float(requested) if requested not in (None, "") else DEFAULT_SECONDS
    except (TypeError, ValueError):
        wanted = DEFAULT_SECONDS
    return max(5.0, min(wanted, ceiling))


def limit_note(budget: float) -> str:
    return (f"Time limit reached ({int(budget)} s). If your program really needs longer, "
            f"raise \u201cProgram time limit\u201d in Settings (up to {int(LIMIT_SECONDS)} s).")


def supported() -> bool:
    """Named pipes are needed for blocking stdin (Linux, as on Vercel)."""
    return hasattr(os, "mkfifo")


def _collection():
    global _indexed
    try:
        from services.shared.redis_client import get_exam_db

        db = get_exam_db()
    except Exception:
        return None
    if db is None:
        return None
    coll = db[COLLECTION]
    if not _indexed:
        try:
            coll.create_index("expireAt", expireAfterSeconds=0)
        except Exception:
            pass
        _indexed = True
    return coll


class Session:
    def __init__(self, owner: str):
        self.id = uuid.uuid4().hex
        self.owner = str(owner or "")
        self.inbox: "queue.Queue[dict]" = queue.Queue()
        self.done = threading.Event()
        self.killed = threading.Event()
        self.coll = _collection()
        self._applied = 0          # next seq to apply
        self._pending: dict[int, dict] = {}
        self._mailbox_seen = 0     # items already read from the mailbox
        if self.coll is not None:
            try:
                self.coll.insert_one({"_id": self.id, "owner": self.owner, "inputs": [],
                                      "expireAt": _expiry(), "createdAt": time.time()})
            except Exception as exc:
                log.warning("live_terminal_mailbox_unavailable", error=str(exc)[:200])
                self.coll = None
        with _local_lock:
            _local[self.id] = self

    # ── input ────────────────────────────────────────────────────────────
    def next_items(self, timeout: float) -> list[dict]:
        """Input items in seq order, from the local inbox and the mailbox."""
        try:
            item = self.inbox.get(timeout=timeout)
            self._stash(item)
            while True:
                self._stash(self.inbox.get_nowait())
        except queue.Empty:
            pass
        if self.coll is not None:
            try:
                doc = self.coll.find_one({"_id": self.id}, {"inputs": {"$slice": [self._mailbox_seen, 1000]}})
                fresh = (doc or {}).get("inputs") or []
                self._mailbox_seen += len(fresh)
                for item in fresh:
                    self._stash(item)
            except Exception:
                pass
        ready = []
        while self._applied in self._pending:
            ready.append(self._pending.pop(self._applied))
            self._applied += 1
        return ready

    def _stash(self, item: dict) -> None:
        try:
            seq = int(item.get("seq"))
        except (TypeError, ValueError):
            return
        if seq >= self._applied:
            self._pending.setdefault(seq, item)

    def close(self) -> None:
        self.done.set()
        with _local_lock:
            _local.pop(self.id, None)
        if self.coll is not None:
            try:
                self.coll.delete_one({"_id": self.id})
            except Exception:
                pass


def _expiry():
    from datetime import datetime, timedelta, timezone

    return datetime.now(timezone.utc) + timedelta(minutes=10)


def push_input(session_id: str, owner: str, item: dict) -> bool:
    """Deliver one input item. False when the session does not exist or is not the caller's."""
    kind = str(item.get("kind") or "")
    if kind not in {"in", "eof", "kill"}:
        raise ValueError("kind must be in, eof or kill")
    clean = {"seq": int(item.get("seq") or 0), "kind": kind, "data": str(item.get("data") or "")[:MAX_INPUT_BYTES]}
    with _local_lock:
        local = _local.get(session_id)
    if local is not None:
        if local.owner != str(owner or ""):
            return False
        local.inbox.put(clean)
        return True
    coll = _collection()
    if coll is None:
        return False
    result = coll.update_one({"_id": session_id, "owner": str(owner or "")}, {"$push": {"inputs": clean}})
    return result.matched_count == 1


# ── running a program ─────────────────────────────────────────────────────

class _Pipe:
    """A named pipe the program reads as stdin; we hold the write end."""

    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix="cl-tty-")
        self.path = os.path.join(self.dir, "stdin")
        os.mkfifo(self.path, 0o600)
        # O_RDWR never blocks on a FIFO (Linux) and keeps it open until we close it.
        self.fd: Optional[int] = os.open(self.path, os.O_RDWR)

    def write(self, data: str) -> None:
        if self.fd is None or not data:
            return
        payload = data.encode("utf-8")
        while payload:
            payload = payload[os.write(self.fd, payload):]

    def close_input(self) -> None:
        if self.fd is not None:
            try:
                os.close(self.fd)
            except OSError:
                pass
            self.fd = None

    def remove(self) -> None:
        self.close_input()
        shutil.rmtree(self.dir, ignore_errors=True)


def run_session(language: str, code: str, owner: str, emit: Callable[[dict], None], filename: str = "", time_limit=None) -> None:
    """Run one live session, calling ``emit`` for every event. Never raises."""
    language = "cpp" if language in {"c++", "cpp"} else str(language or "").lower()
    if language == "js":
        language = "javascript"
    session = Session(owner)
    budget = max_seconds(time_limit)
    started = time.monotonic()
    emit({"type": "session", "id": session.id, "maxSeconds": budget})
    try:
        if language == "java":
            try:
                _run_java_live(session, code, filename, emit, budget, started)
            except Exception as exc:   # no JDK on this instance: gather input first
                log.warning("live_java_unavailable", error=str(exc)[:200])
                _run_java_batch(session, code, emit, budget, started)
            return
        if language not in LANGUAGES:
            emit({"type": "err", "data": f"Live input is not available for {language or 'this file type'} yet.\n"})
            emit({"type": "exit", "code": 1, "durationMs": 0})
            return
        if language == "javascript":
            _run_javascript(session, code, emit, budget, started)
        elif not supported():
            emit({"type": "err", "data": "The live terminal needs a Linux server (it runs on the deployed site).\n"})
            emit({"type": "exit", "code": 1, "durationMs": 0})
        else:
            _run_wasi_program(session, language, code, emit, budget, started)
    except Exception as exc:
        log.error("live_terminal_failed", language=language, error=str(exc)[:500])
        emit({"type": "err", "data": f"\nThe program could not be run: {exc}\n"})
        emit({"type": "exit", "code": 1, "durationMs": int((time.monotonic() - started) * 1000)})
    finally:
        session.close()


def _stream(emit: Callable[[dict], None], kind: str):
    decoder_state = {"pending": b""}

    def on_chunk(chunk: bytes) -> None:
        data = decoder_state["pending"] + chunk
        # Do not split a UTF-8 character across two events.
        cut = len(data)
        for back in range(1, min(4, len(data)) + 1):
            byte = data[-back]
            if byte & 0xC0 == 0x80:
                continue
            if byte & 0x80:
                needed = 2 if byte & 0xE0 == 0xC0 else 3 if byte & 0xF0 == 0xE0 else 4
                if back < needed:
                    cut = len(data) - back
            break
        decoder_state["pending"] = data[cut:]
        if cut:
            emit({"type": kind, "data": data[:cut].decode("utf-8", errors="replace")})

    return on_chunk


def _feed(session: Session, pipe: _Pipe, deadline: float) -> None:
    """Move typed input into the pipe until the program ends."""
    while not session.done.is_set():
        if time.monotonic() >= deadline:
            pipe.close_input()      # a program blocked on input sees EOF and can finish
            return
        for item in session.next_items(POLL_SECONDS):
            if item["kind"] == "in":
                try:
                    pipe.write(item["data"])
                except OSError:
                    pass
            elif item["kind"] == "eof":
                pipe.close_input()
            elif item["kind"] == "kill":
                session.killed.set()
                pipe.close_input()
                return


def _run_wasi_program(session: Session, language: str, code: str, emit, budget: float, started: float) -> None:
    from services.compiler.sandbox import clang_runner, python_runner

    if language == "python":
        emit({"type": "status", "data": "Starting Python…"})
        prepared = python_runner.prepare_live()
    else:
        emit({"type": "status", "data": f"Compiling {'main.c' if language == 'c' else 'main.cpp'}…"})
        program, message = clang_runner.compile_live(language, code)
        if program is None:
            emit({"type": "err", "data": (message or "Compilation failed.").rstrip() + "\n"})
            emit({"type": "exit", "code": 1, "durationMs": int((time.monotonic() - started) * 1000)})
            return
    remaining = budget - (time.monotonic() - started)
    if remaining < 1:
        emit({"type": "exit", "code": 124, "durationMs": int((time.monotonic() - started) * 1000),
              "note": "The session ran out of time before the program started."})
        return

    pipe = _Pipe()
    deadline = time.monotonic() + remaining
    feeder = threading.Thread(target=_feed, args=(session, pipe, deadline), name="live-terminal-input", daemon=True)
    emit({"type": "status", "data": "running"})
    run_started = time.monotonic()
    feeder.start()
    try:
        out, err = _stream(emit, "out"), _stream(emit, "err")
        if language == "python":
            raw = python_runner.run_live(code, prepared, pipe.path, out, err, remaining)
        else:
            raw = clang_runner.run_live(program, pipe.path, out, err, remaining)
    finally:
        session.done.set()
        pipe.remove()
        feeder.join(timeout=1)
    note = ""
    if session.killed.is_set():
        note = "Stopped (Ctrl+C)."
    elif raw.timed_out:
        note = limit_note(budget)
    elif raw.trap:
        note = f"The program crashed: {raw.trap}."
    elif raw.output_truncated:
        note = "Output was truncated."
    event = {"type": "exit", "code": int(raw.exit_code), "durationMs": int((time.monotonic() - run_started) * 1000)}
    if note:
        event["note"] = note
    emit(event)


def _run_javascript(session: Session, code: str, emit, budget: float, started: float) -> None:
    """Run QuickJS in a child process the server can kill (see js_live_child.py)."""
    import subprocess
    import sys

    work = tempfile.mkdtemp(prefix="cl-js-")
    source = os.path.join(work, "main.js")
    with open(source, "w", encoding="utf-8") as handle:
        handle.write(str(code or ""))
    child_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "js_live_child.py")
    # Only what Python needs to start: never the server's secrets.
    env = {key: os.environ[key] for key in ("PATH", "SYSTEMROOT", "LANG") if key in os.environ}
    env["PYTHONIOENCODING"] = "utf-8"
    # The child must import quickjs from wherever this server found it (on
    # Vercel that is a bundled packages directory, not the default path).
    env["PYTHONPATH"] = os.pathsep.join(p for p in sys.path if p)
    deadline = time.monotonic() + max(1.0, budget - (time.monotonic() - started))
    process = subprocess.Popen(
        [sys.executable, "-s", child_script, source],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=work,
    )

    def pump_input() -> None:
        while not session.done.is_set() and process.poll() is None:
            if time.monotonic() >= deadline:
                return
            for item in session.next_items(POLL_SECONDS):
                try:
                    if item["kind"] == "in":
                        process.stdin.write(item["data"].encode("utf-8"))
                        process.stdin.flush()
                    elif item["kind"] == "eof":
                        process.stdin.close()
                    elif item["kind"] == "kill":
                        session.killed.set()
                        process.kill()
                        return
                except (OSError, ValueError):
                    pass

    def pump_output() -> None:
        for raw in process.stdout:
            try:
                event = json.loads(raw.decode("utf-8"))
            except ValueError:
                continue
            emit({"type": "out" if event.get("t") == "out" else "err", "data": str(event.get("d") or "")})

    emit({"type": "status", "data": "running"})
    run_started = time.monotonic()
    feeder = threading.Thread(target=pump_input, name="live-terminal-js-input", daemon=True)
    reader = threading.Thread(target=pump_output, name="live-terminal-js-output", daemon=True)
    feeder.start()
    reader.start()
    timed_out = False
    try:
        try:
            process.wait(timeout=max(0.1, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            timed_out = True
            process.kill()
            process.wait(timeout=5)
        reader.join(timeout=2)
        problems = (process.stderr.read() or b"").decode("utf-8", errors="replace").strip()
        if problems and process.returncode != 0 and not session.killed.is_set() and not timed_out:
            emit({"type": "err", "data": problems[-2000:] + "\n"})
    finally:
        session.done.set()
        feeder.join(timeout=1)
        shutil.rmtree(work, ignore_errors=True)
    code_value = process.returncode if process.returncode is not None else 1
    note = ""
    if session.killed.is_set():
        note = "Stopped (Ctrl+C)."
    elif timed_out:
        code_value, note = 124, limit_note(budget)
    event = {"type": "exit", "code": int(code_value) if code_value >= 0 else 137, "durationMs": int((time.monotonic() - run_started) * 1000)}
    if note:
        event["note"] = note
    emit(event)


def _run_java_live(session: Session, code: str, filename: str, emit, budget: float, started: float) -> None:
    """Java attached to the terminal: prompts appear, then the program waits for Enter."""
    import subprocess

    from services.compiler.sandbox import java_native

    name = os.path.basename(str(filename or "")) or "Main.java"
    emit({"type": "status", "data": f"Compiling {name}…"})
    process, workdir = java_native.live_process(code, name)
    deadline = time.monotonic() + max(1.0, budget - (time.monotonic() - started))
    marker = java_native.LIVE_RUNNING_MARKER

    def pump_input() -> None:
        while not session.done.is_set() and process.poll() is None and time.monotonic() < deadline:
            for item in session.next_items(POLL_SECONDS):
                try:
                    if item["kind"] == "in":
                        process.stdin.write(item["data"].encode("utf-8"))
                        process.stdin.flush()
                    elif item["kind"] == "eof":
                        process.stdin.close()
                    elif item["kind"] == "kill":
                        session.killed.set()
                        process.kill()
                        return
                except (OSError, ValueError):
                    pass

    def pump(stream, kind: str) -> None:
        pending = b""
        running = kind == "out"
        while True:
            chunk = stream.read1(65536) if hasattr(stream, "read1") else stream.read(1)
            if not chunk:
                break
            if not running:
                pending += chunk
                if marker in pending:
                    before, pending = pending.split(marker, 1)
                    if before:
                        emit({"type": "err", "data": before.decode("utf-8", "replace")})
                    emit({"type": "status", "data": "running"})
                    running = True
                    chunk, pending = pending, b""
                elif len(pending) > 65536:
                    chunk, pending = pending, b""
                else:
                    continue
            if chunk:
                emit({"type": kind, "data": chunk.decode("utf-8", "replace")})
        if pending:
            emit({"type": "err", "data": pending.decode("utf-8", "replace")})

    feeder = threading.Thread(target=pump_input, name="live-terminal-java-input", daemon=True)
    out_reader = threading.Thread(target=pump, args=(process.stdout, "out"), daemon=True)
    err_reader = threading.Thread(target=pump, args=(process.stderr, "err"), daemon=True)
    for thread in (feeder, out_reader, err_reader):
        thread.start()
    timed_out = False
    try:
        try:
            process.wait(timeout=max(0.1, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            timed_out = True
            process.kill()
            process.wait(timeout=5)
        out_reader.join(timeout=2)
        err_reader.join(timeout=2)
    finally:
        session.done.set()
        feeder.join(timeout=1)
        shutil.rmtree(workdir, ignore_errors=True)
    note = "Stopped (Ctrl+C)." if session.killed.is_set() else (
        limit_note(budget) if timed_out else "")
    event = {"type": "exit", "code": process.returncode if process.returncode is not None else 1,
             "durationMs": int((time.monotonic() - started) * 1000)}
    if note:
        event["note"] = note
    emit(event)


def _run_java_batch(session: Session, code: str, emit, budget: float, started: float) -> None:
    """Java runs on warm JVMs that take stdin up front, so input is gathered first.

    A program that never reads System.in runs immediately; otherwise the
    student types the input (as in a terminal) and Ctrl+D runs it.
    """
    import re

    from services.compiler.compiler_service import CompilerService

    reads_input = bool(re.search(r"System\s*\.\s*in\b|\bConsole\b|\bScanner\b|BufferedReader", code or ""))
    stdin = ""
    if reads_input:
        emit({"type": "status", "data": "running"})
        emit({"type": "err", "data": "[Java reads all of its input before it starts: type it below, then press Ctrl+D to run]\n"})
        deadline = started + budget - 15
        closed = False
        while not closed and time.monotonic() < deadline:
            for item in session.next_items(POLL_SECONDS):
                if item["kind"] == "in":
                    stdin += item["data"]
                elif item["kind"] == "eof":
                    closed = True
                elif item["kind"] == "kill":
                    emit({"type": "exit", "code": 130, "durationMs": int((time.monotonic() - started) * 1000)})
                    return
        if not closed:
            emit({"type": "exit", "code": 1, "durationMs": int((time.monotonic() - started) * 1000),
                  "note": "No Ctrl+D within the time limit, so the program was not run."})
            return
    emit({"type": "status", "data": "Compiling Main.java…"})
    result = CompilerService.run_code("java", code, stdin)
    emit({"type": "status", "data": "running"})
    if result.get("stdout"):
        emit({"type": "out", "data": result["stdout"]})
    if result.get("stderr"):
        emit({"type": "err", "data": result["stderr"]})
    emit({"type": "exit", "code": int(result.get("code") or 0), "durationMs": int((time.monotonic() - started) * 1000)})


def stream_events(language: str, code: str, owner: str, filename: str = "", time_limit=None):
    """Generator of NDJSON lines for a Flask streaming response."""
    events: "queue.Queue[Optional[dict]]" = queue.Queue()

    def work():
        try:
            run_session(language, code, owner, events.put, filename, time_limit)
        finally:
            events.put(None)

    threading.Thread(target=work, name="live-terminal-session", daemon=True).start()
    while True:
        try:
            item = events.get(timeout=5.0)
        except queue.Empty:
            yield '{"type":"heartbeat"}\n'
            continue
        if item is None:
            return
        # Coalesce output that arrives together into fewer, larger events.
        batch = [item]
        stop = False
        end = time.monotonic() + 0.015
        while time.monotonic() < end:
            try:
                nxt = events.get_nowait()
            except queue.Empty:
                time.sleep(0.003)
                continue
            if nxt is None:
                stop = True
                break
            batch.append(nxt)
        merged: list[dict] = []
        for event in batch:
            if merged and event["type"] in {"out", "err"} and merged[-1]["type"] == event["type"]:
                merged[-1] = {"type": event["type"], "data": merged[-1]["data"] + event["data"]}
            else:
                merged.append(event)
        for event in merged:
            yield json.dumps(event, separators=(",", ":")) + "\n"
        if stop:
            return
