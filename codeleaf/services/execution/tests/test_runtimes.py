"""Real Python/C/C++/Java runtimes. Skipped when wasmtime, the assets or a JDK are absent."""

from __future__ import annotations

import gzip
import importlib.util
import os
import shutil
import threading
import time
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


@needs_wasm
def test_the_epoch_clock_stands_still_between_runs(tmp_path) -> None:
    """An idle server must not wake up 100 times a second for programs it is not running."""
    from codeleaf.services.execution.infrastructure.sandbox import wasi
    from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths

    engine = wasi.WasiEngine(RuntimePaths(RUNTIMES, tmp_path))
    spin = engine.compile(b"\x00asm\x01\x00\x00\x00\x01\x04\x01\x60\x00\x00\x03\x02\x01\x00\x05\x03\x01\x00\x01"
                          b"\x07\x13\x02\x06memory\x02\x00\x06_start\x00\x00"
                          b"\x0a\x09\x01\x07\x00\x03\x40\x0c\x00\x0b\x0b")
    ticks = []

    class Counting:
        def increment_epoch(self) -> None:
            ticks.append(1)
            real.increment_epoch()

    real = engine.engine()
    engine._stop.set()                      # replace the ticker with one that counts
    with engine._active:
        engine._active.notify_all()
    time.sleep(0.1)
    engine._stop = threading.Event()
    threading.Thread(target=engine._tick, args=(Counting(),), daemon=True).start()
    try:
        time.sleep(0.3)
        assert not ticks
        for _ in range(2):                  # it starts again for every run, and still stops a program on time
            result = engine.run(spin, ["spin"], timeout=0.3)
            assert result.timed_out and 0.2 < result.duration < 3
        time.sleep(0.05)
        after = len(ticks)
        time.sleep(0.3)
        assert after >= 40 and len(ticks) - after <= 1
    finally:
        engine.close()


@needs_wasm
@pytest.mark.parametrize("suffix", [".cwasm.zst", ".cwasm.gz"])
def test_a_packed_module_is_unpacked_instead_of_compiled(tmp_path, suffix: str) -> None:
    from codeleaf.services.execution.infrastructure.sandbox import modules, wasi
    from codeleaf.services.execution.infrastructure.sandbox.paths import RuntimePaths

    source = tmp_path / "tiny.wasm"
    source.write_bytes(b"\x00asm\x01\x00\x00\x00")
    paths = RuntimePaths(tmp_path / "runtimes", tmp_path / "cache")
    paths.precompiled_dir.mkdir(parents=True)
    engine = wasi.WasiEngine(paths)
    blob = engine.compile(source.read_bytes()).serialize()
    if suffix.endswith("zst"):
        zstd = pytest.importorskip("backports.zstd")
        parameter = zstd.CompressionParameter
        blob = zstd.compress(blob, options={parameter.compression_level: 19,
                                            parameter.window_log: modules.ZSTD_WINDOW_LOG,
                                            parameter.enable_long_distance_matching: 1})
    else:
        blob = gzip.compress(blob)
    key = modules.artifact_key("tiny", source, paths.precompiled_dir)
    (paths.precompiled_dir / f"{key}{suffix}").write_bytes(blob)
    store = modules.ModuleStore(engine, paths)

    def compile_instead() -> bytes:
        raise AssertionError("the shipped module was not used")

    try:
        assert store.has_precompiled("tiny", source)
        assert store.load("tiny", source, compile_instead, wait=30) is not None
    finally:
        engine.close()
