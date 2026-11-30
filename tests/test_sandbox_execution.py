"""Built-in (Vercel) code execution and the Piston/Paiza fallback chain."""

import importlib.util
import os
from unittest.mock import MagicMock, patch

import pytest

from services.compiler import compiler_service, sandbox
from services.compiler.compiler_service import CompilerService
from services.compiler.sandbox import java_source

HAS_WASMTIME = importlib.util.find_spec("wasmtime") is not None
HAS_JAVA_RUNTIME = importlib.util.find_spec("pythonmonkey") is not None
# clang/wasm-ld compile for several seconds on a cold cache; opt in explicitly.
RUN_CLANG = os.getenv("CODELEAF_TEST_CLANG") == "1"

needs_wasmtime = pytest.mark.skipif(not HAS_WASMTIME, reason="wasmtime is not installed")
needs_java = pytest.mark.skipif(not HAS_JAVA_RUNTIME, reason="pythonmonkey is not installed")
needs_clang = pytest.mark.skipif(not (HAS_WASMTIME and RUN_CLANG), reason="set CODELEAF_TEST_CLANG=1 to run clang tests")


@pytest.fixture(autouse=True)
def _reset_provider_cooldown():
    compiler_service._PROVIDER_COOLDOWN.clear()
    yield
    compiler_service._PROVIDER_COOLDOWN.clear()


def _no_network():
    return patch("services.compiler.compiler_service.requests.post", side_effect=AssertionError("remote provider called"))


# ── Python ──────────────────────────────────────────────────────────────

@needs_wasmtime
def test_python_runs_in_function_with_stdin_for_each_case():
    with _no_network():
        results = CompilerService.execute_batch("python", "n = int(input())\nprint(n * 2)", ["4\n", "21\n"])
    assert [r["stdout"] for r in results] == ["8\n", "42\n"]
    assert all(r["code"] == 0 and r["engine"] == sandbox.ENGINE for r in results)


@needs_wasmtime
def test_python_errors_are_reported_not_retried_remotely():
    with _no_network():
        result = CompilerService.run_piston_code("python", "def f(:\n  pass")
    assert result["code"] != 0
    assert "SyntaxError" in result["stderr"]

    with _no_network():
        result = CompilerService.run_piston_code("python", "raise ValueError('bad input')")
    assert result["code"] == 1
    assert "ValueError: bad input" in result["stderr"]


@needs_wasmtime
def test_python_cannot_see_host_secrets_or_files():
    code = (
        "import os\n"
        "print(sorted(k for k in os.environ if 'SECRET' in k))\n"
        "try:\n    open('/etc/passwd')\nexcept OSError as e:\n    print('blocked')\n"
    )
    with patch.dict(os.environ, {"CODELEAF_TEST_SECRET": "do-not-leak"}), _no_network():
        result = CompilerService.run_piston_code("python", code)
    assert result["stdout"] == "[]\nblocked\n"


@needs_wasmtime
def test_python_time_limit_is_enforced():
    with patch.dict(os.environ, {"CODE_EXECUTION_TIMEOUT_SECONDS": "1"}), _no_network():
        result = CompilerService.run_piston_code("python", "while True:\n    pass")
    assert result["code"] == 124
    assert "Time limit exceeded" in result["stderr"]


@needs_wasmtime
def test_python_third_party_module_falls_back_to_piston():
    response = MagicMock(status_code=200)
    response.json.return_value = {"run": {"stdout": "[0 1 2]\n", "stderr": "", "code": 0}}
    with patch("services.compiler.compiler_service.requests.post", return_value=response) as post:
        result = CompilerService.run_piston_code("python", "import numpy as np\nprint(np.arange(3))")
    assert result["stdout"] == "[0 1 2]\n"
    assert result["engine"] == "piston"
    assert post.call_args.kwargs["json"]["language"] == "python"


# ── Java ────────────────────────────────────────────────────────────────

JAVA_SCANNER = """
import java.util.*;
public class Solution {
  public static void main(String[] args) {
    Scanner sc = new Scanner(System.in);
    int n = sc.nextInt();
    long total = 0;
    for (int i = 0; i < n; i++) total += sc.nextInt();
    System.out.printf("sum=%d avg=%.2f%n", total, (double) total / n);
    System.out.println("Scanner stays in strings");
  }
}
"""


@needs_java
def test_java_scanner_and_printf_run_in_function():
    with _no_network():
        results = CompilerService.execute_batch("java", JAVA_SCANNER, ["3\n1 2 3\n", "2\n10 5\n"], "Solution.java", True)
    assert [r["stdout"] for r in results] == [
        "sum=6 avg=2.00\nScanner stays in strings\n",
        "sum=15 avg=7.50\nScanner stays in strings\n",
    ]
    assert all(r["engine"] == sandbox.ENGINE for r in results)


@needs_java
def test_java_buffered_io_exit_code_and_exceptions():
    code = """
import java.io.*;
public class Main {
  public static void main(String[] args) throws IOException {
    BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
    PrintWriter out = new PrintWriter(new BufferedWriter(new OutputStreamWriter(System.out)));
    String line = br.readLine();
    out.println("got " + line);
    out.flush();
    if (line.equals("exit")) System.exit(4);
    throw new IllegalStateException("boom");
  }
}
"""
    with _no_network():
        exited, thrown = CompilerService.execute_batch("java", code, ["exit\n", "other\n"])
    assert exited["stdout"] == "got exit\n" and exited["code"] == 4
    assert thrown["code"] == 1
    assert 'Exception in thread "main" java.lang.IllegalStateException: boom' in thrown["stderr"]


@needs_java
def test_java_syntax_error_is_reported_by_builtin_javac():
    with _no_network():
        result = CompilerService.run_piston_code("java", "public class Main { public static void main(String[] a) { int x = ; } }")
    assert result["code"] == 1
    assert "Main.java:1: error:" in result["stderr"]


@needs_java
def test_java_missing_class_library_api_falls_back_to_piston():
    response = MagicMock(status_code=200)
    response.json.return_value = {"compile": {"code": 0}, "run": {"stdout": "x\n", "stderr": "", "code": 0}}
    code = 'public class Main { public static void main(String[] a) { try { throw new RuntimeException("x"); } catch (Exception e) { System.out.println(e.getMessage()); } } }'
    with patch("services.compiler.compiler_service.requests.post", return_value=response) as post:
        result = CompilerService.run_piston_code("java", code)
    assert result["stdout"] == "x\n"
    assert result["engine"] == "piston"
    post.assert_called_once()


@needs_java
def test_java_infinite_loop_is_killed_per_case():
    code = "public class Main { public static void main(String[] a) { long i = 0; while (a.length >= 0) i++; } }"
    with patch.dict(os.environ, {"CODE_EXECUTION_TIMEOUT_SECONDS": "1"}), _no_network():
        results = CompilerService.execute_batch("java", code, ["", ""])
    assert [r["code"] for r in results] == [124, 124]


def test_java_rewriter_leaves_literals_and_comments_alone():
    source = (
        "import java.util.Scanner;\n"
        "public class Main {\n"
        "  // Scanner in a comment\n"
        "  public static void main(String[] a) {\n"
        "    Scanner s = new java.util.Scanner(System.in);\n"
        "    System.out.printf(\"%d Scanner System.exit(\", 1);\n"
        "    System.exit(0);\n"
        "  }\n"
        "}\n"
    )
    rewritten, _ = java_source.rewrite(source)
    assert rewritten.count("\n") == source.count("\n")  # line numbers preserved
    assert "import" not in rewritten.splitlines()[0]
    assert "CodeLeafScanner s = new CodeLeafScanner(System.in);" in rewritten
    assert "// Scanner in a comment" in rewritten
    assert 'CodeLeafFormat.printf("%d Scanner System.exit(", 1);' in rewritten
    assert "CodeLeafSystem.exit(0);" in rewritten


def test_java_interop_apis_are_never_compiled_locally():
    hidden = 'public class Main { String s = "//"; @org.teavm.jso.JSBody(script = "return 1") static native int f(); public static void main(String[] a) {} }'
    assert java_source.prepare(hidden, "Main").fallback_reason
    escaped = 'public class Main { \\u0040JSBody(script="") static int f() { return 0; } public static void main(String[] a) {} }'
    assert java_source.prepare(escaped, "Main").fallback_reason
    plain = 'public class Main { public static void main(String[] a) { System.out.println("native teavm JSBody"); } }'
    assert java_source.prepare(plain, "Main").fallback_reason is None


# ── C / C++ ─────────────────────────────────────────────────────────────

@needs_clang
def test_c_and_cpp_compile_once_and_run_each_case():
    c_code = '#include <stdio.h>\nint main(void){int a,b; scanf("%d %d",&a,&b); printf("%d\\n", a+b); return 0;}'
    cpp_code = (
        "#include <bits/stdc++.h>\nusing namespace std;\n"
        "int main(){int n; cin>>n; vector<int> v(n); for(auto&x:v)cin>>x; sort(v.begin(), v.end()); "
        "cout<<v.front()<<' '<<v.back()<<'\\n';}"
    )
    with _no_network():
        c_results = CompilerService.execute_batch("c", c_code, ["1 2\n", "40 2\n"])
        cpp_results = CompilerService.execute_batch("cpp", cpp_code, ["3\n5 1 9\n"])
    assert [r["stdout"] for r in c_results] == ["3\n", "42\n"]
    assert cpp_results[0]["stdout"] == "1 9\n"


@needs_clang
def test_cpp_compile_error_is_reported_locally():
    with _no_network():
        result = CompilerService.run_piston_code("cpp", "int main() { int x = ; }")
    assert result["code"] != 0
    assert "error:" in result["stderr"]


@needs_wasmtime
def test_slow_cold_compile_does_not_block_the_request(tmp_path):
    import time
    import wasmtime
    from services.compiler.sandbox import wasi

    source = tmp_path / "tiny.wasm"
    source.write_bytes(wasmtime.wat2wasm("(module)"))

    def slow_read():
        time.sleep(1.5)
        return source.read_bytes()

    name = f"tiny-{time.monotonic_ns()}"
    started = time.monotonic()
    with pytest.raises(sandbox.SandboxUnavailable, match="still being prepared"):
        wasi.load_module(name, source, slow_read, wait=0.1)
    assert time.monotonic() - started < 1.0
    # The background compile finishes and later requests use it.
    assert wasi.load_module(name, source, slow_read, wait=5) is not None


# ── Fallback chain ──────────────────────────────────────────────────────

def test_unavailable_builtin_runtime_uses_piston_then_paiza():
    piston_down = MagicMock(status_code=503)
    paiza_created = MagicMock(status_code=200)
    paiza_created.json.return_value = {"id": "run-1"}
    paiza_done = MagicMock(status_code=200)
    paiza_done.json.return_value = {"status": "completed", "stdout": "ok\n", "stderr": "", "build_stderr": "", "exit_code": 0, "build_result": "success"}
    with patch.object(sandbox, "run", side_effect=sandbox.SandboxUnavailable("assets missing")), \
            patch("services.compiler.compiler_service.requests.post", side_effect=[piston_down, paiza_created]), \
            patch("services.compiler.compiler_service.requests.get", return_value=paiza_done):
        result = CompilerService.run_piston_code("cpp", "int main(){}")
    assert result["stdout"] == "ok\n"
    assert result["engine"] == "paiza"


def test_clear_error_when_every_engine_is_unavailable():
    with patch.object(sandbox, "run", side_effect=sandbox.SandboxUnavailable("assets missing")), \
            patch("services.compiler.compiler_service.requests.post", return_value=MagicMock(status_code=503)):
        result = CompilerService.run_piston_code("c", "int main(void){return 0;}")
    assert result["code"] == 1
    assert "Piston, Paiza" in result["stderr"]


def test_retired_grading_inputs_endpoint_does_not_leak_hidden_inputs():
    from api.index import handler

    response = handler.test_client().post("/api/exam/room/ROOM-1/question/q1/grading-inputs", json={"studentId": "s1"})
    assert response.status_code == 410
    assert "cases" not in response.get_json()


@needs_wasmtime
def test_run_route_streams_real_progress_then_the_normal_result():
    import json
    from api.index import handler

    response = handler.test_client().post(
        "/api/sandbox/run",
        json={"language": "python", "code": "print(int(input()) * 3)", "stdin": "7\n"},
        headers={"Accept": "application/x-ndjson"},
    )
    assert response.mimetype == "application/x-ndjson"
    messages = [json.loads(line) for line in response.get_data(as_text=True).splitlines() if line.strip()]
    progress_events = [m for m in messages if m["type"] == "progress"]
    percents = [m["percent"] for m in progress_events]
    assert percents == sorted(percents) and percents[-1] == 100
    assert {"prepare", "run", "done"} <= {m["stage"] for m in progress_events}
    assert messages[-1]["type"] == "result"
    assert messages[-1]["data"]["stdout"] == "21\n"


def test_run_route_without_stream_header_returns_plain_json():
    from api.index import handler

    with patch.object(CompilerService, "run_piston_code", return_value={"stdout": "x", "stderr": "", "code": 0, "output": "x"}):
        response = handler.test_client().post("/api/sandbox/run", json={"language": "python", "code": "print(1)"})
    assert response.mimetype == "application/json"
    assert response.get_json()["stdout"] == "x"
