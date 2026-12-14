"""Child process for live-terminal JavaScript (QuickJS).

QuickJS cannot call back into Python while it has a time limit, and without
one an endless loop could never be stopped. So the script runs here, in its
own process, with no time limit: the parent kills the process at the session
deadline or on Ctrl+C.

Protocol: the source is read from the file named in argv[1]; stdin carries the
user's typed input; stdout carries one JSON event per line
({"t": "out" | "err", "d": text}).
"""

import json
import sys

import quickjs

MEMORY_LIMIT_BYTES = 32 * 1024 * 1024
STACK_LIMIT_BYTES = 512 * 1024


def _send(kind: str, text) -> None:
    sys.stdout.write(json.dumps({"t": kind, "d": str(text)}) + "\n")
    sys.stdout.flush()


def _read_line(*_args) -> str:
    line = sys.stdin.readline()
    return line[:-1] if line.endswith("\n") else line


def main() -> int:
    with open(sys.argv[1], encoding="utf-8") as handle:
        source = handle.read()
    context = quickjs.Context()
    context.set_memory_limit(MEMORY_LIMIT_BYTES)
    context.set_max_stack_size(STACK_LIMIT_BYTES)
    context.add_callable("__clOut", lambda text: _send("out", text))
    context.add_callable("__clErr", lambda text: _send("err", text))
    context.add_callable("__clRead", _read_line)
    context.eval("""
      (() => {
        const format = v => { if (typeof v === 'string') return v; try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch (_) { return String(v); } };
        const out = (...v) => __clOut(v.map(format).join(' ') + '\\n');
        const err = (...v) => __clErr(v.map(format).join(' ') + '\\n');
        Object.defineProperty(globalThis, 'console', { value: Object.freeze({ log: out, info: out, warn: err, error: err }) });
        Object.defineProperty(globalThis, 'readline', { value: (message) => { if (message !== undefined) __clOut(String(message)); return __clRead(); } });
        Object.defineProperty(globalThis, 'prompt', { value: (message) => { if (message !== undefined) __clOut(String(message)); return __clRead(); } });
      })();
    """)
    try:
        context.eval(source)
    except quickjs.JSException as exc:
        _send("err", f"{exc}\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
