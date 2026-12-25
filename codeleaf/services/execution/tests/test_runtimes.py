"""Real Python/C/C++/Java runtimes. Skipped when wasmtime, the assets or a JDK are absent."""

from __future__ import annotations

import importlib.util
import os
import shutil
from pathlib import Path

import pytest

from codeleaf.common.config import Env
from codeleaf.contracts.execution import CaseStatus, ExecutionRequest, Language
from codeleaf.services.execution.application.executor import ExecutionPolicy, SandboxExecutor
from codeleaf.services.execution.config import ExecutionConfig
from codeleaf.services.execution.infrastructure.runtime_manager import RuntimeManager
from codeleaf.services.execution.infrastructure.sandbox.paths import default_runtime_dir

pytestmark = pytest.mark.runtime
RUNTIMES = default_runtime_dir()
HAS_WASMTIME = importlib.util.find_spec("wasmtime") is not None


def _jdk_home() -> str | None:
    for candidate in (os.environ.get("CODELEAF_JDK_HOME"), os.environ.get("JAVA_HOME")):
        if candidate and (Path(candidate) / "bin").is_dir():
            return candidate
    javac = shutil.which("javac")
    return str(Path(javac).resolve().parents[1]) if javac else None


JDK = _jdk_home()
needs_wasm = pytest.mark.skipif(not HAS_WASMTIME, reason="wasmtime is not installed")
needs_jdk = pytest.mark.skipif(JDK is None, reason="no JDK found")


@pytest.fixture(scope="module")
def executor(tmp_path_factory):
    config = ExecutionConfig.from_env(Env({
        "CODELEAF_RUNTIME_DIR": str(RUNTIMES), "CODELEAF_RUNTIME_CACHE": str(tmp_path_factory.mktemp("cache")),
        "CODELEAF_JDK_HOME": JDK or "", "CODELEAF_JAVA_ENGINE": "openjdk", "CODE_EXECUTION_TIMEOUT_SECONDS": "2",
        "CODELEAF_PYTHON_WARMUP_WAIT_SECONDS": "120", "CODELEAF_CLANG_WARMUP_WAIT_SECONDS": "300"}))
    manager = RuntimeManager(config)
    yield SandboxExecutor(manager.registry, admission=manager.admission, warmup=manager.warmup,
                          policy=ExecutionPolicy(limits=config.limits, batch_budget_seconds=600))
    manager.close()


def run(executor, language: Language, source: str, *stdins: str, filename: str = ""):
    return executor.execute(ExecutionRequest(language, source, stdins or ("",), filename=filename))


@needs_wasm
def test_python(executor) -> None:
    out = run(executor, Language.PYTHON, "print(int(input()) * 2)", "21", "x")
    assert out[0].ok and out[0].stdout.strip() == "42"
    assert out[1].exit_code == 1 and "ValueError" in out[1].stderr
    assert run(executor, Language.PYTHON, "import numpy")[0].status is CaseStatus.UNSUPPORTED
    assert run(executor, Language.PYTHON, "while True: pass")[0].status is CaseStatus.TIMEOUT


@needs_wasm
@pytest.mark.parametrize("language, source", [
    (Language.C, '#include <stdio.h>\nint main(){int n; scanf("%d",&n); printf("%d\\n", n*2);}'),
    (Language.CPP, "#include <iostream>\nint main(){int n; std::cin>>n; std::cout<<n*2<<std::endl;}"),
])
def test_c_family(executor, language: Language, source: str) -> None:
    out = run(executor, language, source, "21")
    assert out[0].ok and out[0].stdout.strip() == "42", out[0].stderr
    assert run(executor, language, "int main( {")[0].status is CaseStatus.COMPILE_ERROR


@needs_jdk
def test_java_on_a_warm_jvm(executor) -> None:
    source = ("import java.util.*;\npublic class Main { public static void main(String[] a) {"
              " System.out.println(new Scanner(System.in).nextInt() * 2); } }")
    out = run(executor, Language.JAVA, source, "21", "4")
    assert [r.stdout.strip() for r in out] == ["42", "8"] and out[0].engine == "openjdk"
    assert run(executor, Language.JAVA, "public class Main { int x = ; }")[0].status is CaseStatus.COMPILE_ERROR
    refused = run(executor, Language.JAVA,
                  "public class Main { public static void main(String[] a) throws Exception {"
                  " new java.io.FileReader(\"/etc/passwd\"); } }")
    assert refused[0].status is CaseStatus.RESTRICTED
    looping = run(executor, Language.JAVA,
                  "public class Main { public static void main(String[] a) { while (true) {} } }", "", "")
    assert [r.status for r in looping] == [CaseStatus.TIMEOUT, CaseStatus.TIMEOUT]
    exited = run(executor, Language.JAVA,
                 'public class Main { public static void main(String[] a) { System.out.print("x"); System.exit(3); }}')
    assert exited[0].exit_code == 3 and exited[0].stdout == "x"
