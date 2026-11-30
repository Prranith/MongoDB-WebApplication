"""Child process: compile and run Java with TeaVM inside SpiderMonkey.

This script is started by ``java_runner`` with a minimal environment. It
reads one JSON request from stdin and writes JSON lines to stdout:

  {"type": "compiled"}                       compilation and Wasm generation succeeded
  {"type": "compile_error", "diagnostics": [...]}
  {"type": "fallback", "reason": "..."}      the runtime cannot run this program
  {"type": "result", "index": i, ...}        one per input, in order
  {"type": "done"}

Only PythonMonkey's native SpiderMonkey extension is loaded. The Python
package wrapper (which installs a JS-to-Python bridge and a CommonJS loader)
is never imported, so JavaScript in this process has no route to Python,
the filesystem or the network. The parent enforces time limits by killing
this process.
"""

from __future__ import annotations

import asyncio
import glob
import importlib.machinery
import importlib.util
import json
import os
import re
import sys

ALLOWED_IMPORT_MODULES = {"teavm", "teavmJso", "teavmConsole", "teavmMath", "teavmDate", "wasm:js-string"}


def emit(message: dict) -> None:
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def clean(value) -> str:
    text = str(value if value is not None else "")
    return text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")


def load_spidermonkey():
    spec = importlib.util.find_spec("pythonmonkey")
    if spec is None or not spec.submodule_search_locations:
        raise ImportError("pythonmonkey is not installed")
    base = list(spec.submodule_search_locations)[0]
    candidates = [
        path for path in glob.glob(os.path.join(base, "pythonmonkey*"))
        if path.endswith((".so", ".pyd")) and os.path.isfile(path)
    ]
    if not candidates:
        raise ImportError("pythonmonkey native extension not found")
    loader = importlib.machinery.ExtensionFileLoader("pythonmonkey.pythonmonkey", candidates[0])
    module_spec = importlib.util.spec_from_loader("pythonmonkey.pythonmonkey", loader)
    module = importlib.util.module_from_spec(module_spec)
    loader.exec_module(module)
    return module


def runtime_source(teavm_dir: str) -> str:
    source = open(os.path.join(teavm_dir, "compiler.wasm-runtime.js"), encoding="utf-8").read()
    export_at = source.rindex("export{")
    clause = source[export_at:]
    match = re.search(r"\b([A-Za-z_$][\w$]*) as load\b", clause)
    if not match:
        raise RuntimeError("unexpected TeaVM runtime layout")
    return "(function(){" + source[:export_at] + f"globalThis.__codeleafTeaVM={{load:{match.group(1)}}};" + "})();"


HARNESS = r"""
(function () {
  const noop = function () {};
  globalThis.console = { log: noop, error: noop, warn: noop, info: noop, debug: noop };
  const ALLOWED = new Set(%(allowed)s);
  const OUTPUT_LIMIT = %(limit)d;
  const EXIT_MARKER = %(exit)s;
  const UNSUPPORTED_MARKER = %(unsupported)s;
  let compilerModule = null;

  globalThis.__codeleafSetup = async function (compilerBytes, sdk, classlib) {
    compilerModule = await globalThis.__codeleafTeaVM.load(new Uint8Array(compilerBytes), { noAutoImports: true });
    globalThis.__codeleafMake = function () {
      const compiler = compilerModule.exports.createCompiler();
      compiler.setSdk(new Int8Array(sdk));
      compiler.setTeaVMClasslib(new Int8Array(classlib));
      return compiler;
    };
    return true;
  };

  globalThis.__codeleafCompile = function (filesJson, launcher) {
    const files = JSON.parse(String(filesJson));
    const compiler = globalThis.__codeleafMake();
    const diagnostics = [];
    const registration = compiler.onDiagnostic(function (d) {
      if (!d) return;
      const location = d.location || d.start || d.position || {};
      diagnostics.push({
        severity: String(d.severity || 'error').toLowerCase(),
        file: String(d.fileName || d.file || (location && location.fileName) || ''),
        line: Number(d.lineNumber || d.line || location.line || location.lineNumber || 0),
        column: Number(d.columnNumber || d.column || location.column || location.columnNumber || 0),
        message: String(d.message || d.detail || d || '')
      });
    });
    for (const name of Object.keys(files)) compiler.addSourceFile(name, String(files[name]));
    const ok = compiler.compile();
    if (!ok) { if (registration && registration.destroy) registration.destroy(); return JSON.stringify({ stage: 'javac', diagnostics }); }
    const outputName = 'codeleaf' + Date.now().toString(36);
    if (!compiler.generateWebAssembly({ outputName: outputName, mainClass: launcher })) {
      return JSON.stringify({ stage: 'generate', diagnostics });
    }
    const wasm = compiler.getWebAssemblyOutputFile(outputName + '.wasm');
    let modules;
    try {
      modules = WebAssembly.Module.imports(new WebAssembly.Module(wasm, { builtins: ['js-string'] })).map(i => i.module);
    } catch (e) {
      modules = WebAssembly.Module.imports(new WebAssembly.Module(wasm)).map(i => i.module);
    }
    const unexpected = modules.filter(m => !ALLOWED.has(m));
    if (unexpected.length) return JSON.stringify({ stage: 'imports', unexpected: Array.from(new Set(unexpected)) });
    globalThis.__codeleafProgram = wasm;
    return JSON.stringify({ stage: 'ok' });
  };

  globalThis.__codeleafRun = async function (stdin) {
    let stdout = '';
    let stderr = '';
    let limited = false;
    const push = function (which, ch) {
      if (stdout.length + stderr.length >= OUTPUT_LIMIT) { limited = true; throw new Error('__codeleaf_output_limit__'); }
      if (which) stderr += String.fromCharCode(ch); else stdout += String.fromCharCode(ch);
    };
    let failure = null;
    try {
      const program = await globalThis.__codeleafTeaVM.load(globalThis.__codeleafProgram, {
        noAutoImports: true,
        installImports: function (imports) {
          imports.teavmConsole.putcharStdout = function (ch) { push(false, ch); };
          imports.teavmConsole.putcharStderr = function (ch) { push(true, ch); };
          imports.teavmConsole.getcharStdin = function () { return -1; };
        }
      });
      await program.exports.main([String(stdin)]);
    } catch (error) {
      failure = limited ? '__codeleaf_output_limit__' : (String(error && error.constructor && error.constructor.name || 'Error') + ': ' + String(error && error.message || error));
    }
    let exitCode = null;
    let unsupported = null;
    const exitAt = stderr.lastIndexOf(EXIT_MARKER);
    if (exitAt >= 0) {
      exitCode = parseInt(stderr.slice(exitAt + EXIT_MARKER.length), 10);
      stderr = stderr.slice(0, exitAt).replace(/\n$/, '');
    }
    const unsupportedAt = stderr.lastIndexOf(UNSUPPORTED_MARKER);
    if (unsupportedAt >= 0) {
      unsupported = stderr.slice(unsupportedAt + UNSUPPORTED_MARKER.length).split('\n')[0];
      stderr = stderr.slice(0, unsupportedAt).replace(/\n$/, '');
    }
    return JSON.stringify({ stdout, stderr, exitCode: Number.isFinite(exitCode) ? exitCode : null, failure, unsupported, limited });
  };
})();
"""


async def main() -> None:
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    try:
        pm = load_spidermonkey()
    except Exception as exc:
        emit({"type": "unavailable", "reason": f"Java runtime unavailable: {exc}"})
        return

    teavm = request["teavmDir"]
    pm.eval(runtime_source(teavm))
    pm.eval(HARNESS % {
        "allowed": json.dumps(sorted(ALLOWED_IMPORT_MODULES)),
        "limit": int(request.get("outputLimit", 1 << 20)),
        "exit": json.dumps(request["exitMarker"]),
        "unsupported": json.dumps(request["unsupportedMarker"]),
    })
    # The JS world never receives a Python object: only bytes and strings
    # cross the boundary, and the Python bridge object does not exist.
    if pm.eval("typeof globalThis.python") != "undefined":
        emit({"type": "unavailable", "reason": "unexpected Python bridge in the Java runtime"})
        return

    def read(name):
        with open(os.path.join(teavm, name), "rb") as handle:
            return bytearray(handle.read())

    await pm.eval("globalThis.__codeleafSetup")(
        read("compiler.wasm"), read("compile-classlib-teavm.bin"), read("runtime-classlib-teavm.bin")
    )
    emit({"type": "stage", "stage": "javac"})
    compiled = json.loads(str(pm.eval("globalThis.__codeleafCompile")(json.dumps(request["files"]), str(request["launcher"]))))
    stage = str(compiled["stage"])
    if stage == "javac":
        diagnostics = [
            {key: clean(item[key]) if key in {"severity", "file", "message"} else int(item[key] or 0)
             for key in ("severity", "file", "line", "column", "message")}
            for item in compiled["diagnostics"]
        ]
        emit({"type": "compile_error", "diagnostics": diagnostics})
        return
    if stage == "generate":
        messages = [clean(item["message"]) for item in compiled["diagnostics"]]
        emit({"type": "fallback", "reason": "the Java class library used by this program is not available in the built-in runtime", "detail": messages[:5]})
        return
    if stage == "imports":
        emit({"type": "fallback", "reason": "the program requires host interop that the built-in runtime blocks"})
        return
    emit({"type": "compiled"})

    run = pm.eval("globalThis.__codeleafRun")
    for index, stdin in enumerate(request["stdins"]):
        result = json.loads(str(await run(str(stdin or ""))))
        exit_code = result["exitCode"]
        emit({
            "type": "result",
            "index": index,
            "stdout": clean(result["stdout"]),
            "stderr": clean(result["stderr"]),
            "exitCode": None if exit_code is None else int(exit_code),
            "failure": None if result["failure"] is None else clean(result["failure"]),
            "unsupported": None if result["unsupported"] is None else clean(result["unsupported"]),
            "limited": bool(result["limited"]),
        })
    emit({"type": "done"})


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as exc:  # report instead of dying silently
        emit({"type": "unavailable", "reason": f"Java runtime failed: {type(exc).__name__}: {str(exc)[:300]}"})
