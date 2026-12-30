from __future__ import annotations

import json
import threading
from pathlib import Path

import pytest

from codeleaf.common.cache import TTLCache
from codeleaf.common.clock import FrozenClock
from codeleaf.common.config import Env
from codeleaf.common.errors import RateLimited
from codeleaf.common.ratelimit import RateLimiter
from codeleaf.app.testing import Harness
from codeleaf.contracts.events import CodeExecuted
from codeleaf.contracts.execution import CaseResult, CaseStatus, CodeExecutor, ExecutionRequest, Language
from codeleaf.contracts.jobs import JobContext, JobHandlerRegistry, JobQueue, Priority
from codeleaf.services.execution.application.health import HealthService
from codeleaf.services.execution.application.runs import RUN_JOB_KIND
from codeleaf.services.execution.config import ExecutionConfig
from codeleaf.services.execution.tests.fakes import InlineJobQueue

pytest.importorskip("quickjs")
URL = "/api/v1/executions"
JS = {"language": "javascript", "source": "console.log(Number(readline()) * 2)", "stdin": "21"}


@pytest.fixture
def queue() -> InlineJobQueue:
    return InlineJobQueue()


def make(queue: InlineJobQueue, tmp_path: Path, **kwargs) -> Harness:
    # An empty runtime dir keeps the WebAssembly/JVM runtimes out of these tests.
    env = {"CODELEAF_RUNTIME_DIR": str(tmp_path / "runtimes"), "CODELEAF_RUNTIME_CACHE": str(tmp_path / "cache"),
           **kwargs.pop("env", {})}
    return Harness(services=["execution"], fakes={JobQueue: queue, JobHandlerRegistry: queue}, env=env, **kwargs)


@pytest.fixture
def harness(queue: InlineJobQueue, tmp_path: Path) -> Harness:
    return make(queue, tmp_path)


# POST /executions ---------------------------------------------------------------
def test_run_returns_the_result_and_submits_an_interactive_job(harness: Harness, queue: InlineJobQueue) -> None:
    response = harness.client.post(URL, json=JS)

    assert response.status_code == 200
    body = response.json()
    assert body == {"language": "javascript", "status": "ok", "stdout": "42", "stderr": "", "output": "42",
                    "exitCode": 0, "durationMs": body["durationMs"], "engine": "quickjs"}
    spec = queue.submitted[0]
    assert spec.kind == RUN_JOB_KIND and spec.priority is Priority.INTERACTIVE
    assert spec.owner.startswith("ip:") and spec.payload["language"] == "javascript"
    assert harness.events.of_type(CodeExecuted)[0].ok


def test_signed_in_caller_owns_the_job(harness: Harness, queue: InlineJobQueue) -> None:
    harness.login_as("u1").post(URL, json=JS)
    assert queue.submitted[0].owner == "user:u1"


def test_program_errors_are_results_not_http_errors(harness: Harness) -> None:
    body = harness.client.post(URL, json={**JS, "source": "throw new Error('nope')"}).json()
    assert body["status"] == "runtime_error" and body["exitCode"] == 1 and "nope" in body["output"]


def test_whitespace_in_source_and_stdin_is_preserved(harness: Harness) -> None:
    body = harness.client.post(URL, json={"language": "js", "source": "console.log(JSON.stringify(readline()))",
                                          "stdin": "  padded  "}).json()
    assert body["stdout"] == '"  padded  "'


def test_missing_runtime_is_reported_as_unavailable(harness: Harness) -> None:
    body = harness.client.post(URL, json={"language": "c", "source": "int main(){}"}).json()
    assert body["status"] == "unavailable" and body["exitCode"] == 1 and body["stderr"]


def test_java_filename_must_match_the_public_class(harness: Harness) -> None:
    body = harness.client.post(URL, json={"language": "java", "filename": "Main.java",
                                          "source": "public class Solution { public static void main(String[] a){} }"}
                               ).json()
    assert body["status"] == "compile_error" and "Solution.java" in body["stderr"]


def test_invalid_language_and_oversized_bodies(harness: Harness) -> None:
    bad = harness.client.post(URL, json={"language": "cobol", "source": "x"})
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "VALIDATION_FAILED"

    big = harness.client.post(URL, json={"language": "python", "source": "é" * (200 * 1024)})
    assert big.status_code == 413 and big.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"

    missing = harness.client.post(URL, json={"language": "python"})
    assert missing.status_code == 422


def test_queued_job_returns_202(harness: Harness, queue: InlineJobQueue) -> None:
    queue.hold = True
    response = harness.client.post(URL, json=JS)
    assert response.status_code == 202
    assert response.json() == {"job": {"id": "job-1", "state": "queued", "position": 1}}


def test_failed_job_returns_its_error_envelope(harness: Harness, queue: InlineJobQueue) -> None:
    def broken(context: JobContext):
        from codeleaf.contracts.jobs import JobRejected

        raise JobRejected("EXECUTION_BROKEN", "Could not run", 503)

    queue.handlers[RUN_JOB_KIND] = broken
    response = harness.client.post(URL, json=JS)
    assert response.status_code == 503
    assert response.json() == {"error": {"code": "EXECUTION_BROKEN", "message": "Could not run"}}


def test_ndjson_streams_progress_then_the_result(harness: Harness) -> None:
    response = harness.client.post(URL, json=JS, headers={"Accept": "application/x-ndjson"})

    lines = [json.loads(line) for line in response.text.splitlines() if line.strip()]
    assert response.headers["content-type"].startswith("application/x-ndjson")
    assert any(line["type"] == "progress" and line["stage"] == "run" for line in lines)
    percents = [line["percent"] for line in lines if line["type"] == "progress"]
    assert percents == sorted(percents) and percents[-1] == 100
    assert lines[-1]["type"] == "result" and lines[-1]["status"] == 200 and lines[-1]["body"]["stdout"] == "42"


def test_ndjson_stream_ends_with_job_errors(harness: Harness, queue: InlineJobQueue) -> None:
    from codeleaf.contracts.jobs import JobRejected

    queue.handlers[RUN_JOB_KIND] = lambda context: (_ for _ in ()).throw(JobRejected("NOPE", "No", 409))
    response = harness.client.post(URL, json=JS, headers={"Accept": "application/x-ndjson"})
    last = json.loads(response.text.strip().splitlines()[-1])
    assert last == {"type": "result", "status": 409, "body": {"error": {"code": "NOPE", "message": "No"}}}


def test_runs_are_rate_limited(queue: InlineJobQueue, tmp_path: Path) -> None:
    harness = make(queue, tmp_path, settings={"rate_limits_enabled": True})
    harness.container.resolve(RateLimiter).update(adaptive={"enabled": False})  # the declared limits, whatever the load
    statuses = [harness.client.post(URL, json=JS).status_code for _ in range(6)]
    assert statuses == [200] * 5 + [429]


def test_job_handler_is_registered_and_runs_from_the_payload(harness: Harness, queue: InlineJobQueue) -> None:
    result = queue.handlers[RUN_JOB_KIND](JobContext(job_id="j", kind=RUN_JOB_KIND, owner="ip:x", attempt=1,
                                                     payload={"language": "js", "source": "console.log(7)"}))
    assert result["stdout"] == "7" and result["language"] == "javascript"


def test_executor_is_provided_to_other_services(harness: Harness) -> None:
    executor = harness.container.resolve(CodeExecutor)
    out = executor.execute(ExecutionRequest(Language.JAVASCRIPT, "console.log(readline())", ("a", "b")))
    assert [r.stdout for r in out] == ["a", "b"]
    assert Language.JAVA in executor.languages()


# GET /executions/languages ----------------------------------------------------------
def test_languages_lists_every_runtime(harness: Harness) -> None:
    body = harness.client.get(f"{URL}/languages").json()
    items = {item["id"]: item for item in body["items"]}
    assert list(items) == ["python", "c", "cpp", "java", "javascript"] and body["total"] == 5
    assert items["cpp"]["label"] == "C++"
    assert items["javascript"]["ready"] is True and items["python"]["ready"] is False


# GET /executions/health ------------------------------------------------------------
def test_health_probes_and_caches(harness: Harness) -> None:
    first = harness.client.get(f"{URL}/health", params={"lang": "javascript"}).json()
    assert first["status"] == "ok" and first["cached"] is False
    assert first["languages"]["javascript"]["ok"] is True and first["languages"]["javascript"]["engine"] == "quickjs"
    assert "javaSandbox" not in first

    assert harness.client.get(f"{URL}/health", params={"lang": "javascript"}).json()["cached"] is True
    harness.clock.advance(61)
    assert harness.client.get(f"{URL}/health", params={"lang": "javascript"}).json()["cached"] is False
    assert harness.events.of_type(CodeExecuted) == []  # probes are not user activity


def test_health_reports_degraded_runtimes(harness: Harness) -> None:
    body = harness.client.get(f"{URL}/health", params={"lang": "python,java,bogus"}).json()
    assert body["status"] == "degraded" and set(body["languages"]) == {"python", "java"}
    assert body["languages"]["python"]["reason"].startswith("unavailable")
    assert body["javaSandbox"] == {"ok": False, "reason": "no bundled JDK"}


def test_disabled_sandbox(queue: InlineJobQueue, tmp_path: Path) -> None:
    harness = make(queue, tmp_path, env={"CODELEAF_SANDBOX": "0"})
    assert harness.client.post(URL, json=JS).json()["status"] == "unavailable"
    assert all(not item["ready"] for item in harness.client.get(f"{URL}/languages").json()["items"])


def test_prewarm_runs_on_start_only_when_enabled(queue: InlineJobQueue, tmp_path: Path) -> None:
    harness = make(queue, tmp_path, settings={"prewarm_runtimes": True}, env={"CODELEAF_SANDBOX_PREWARM": "js"})
    assert harness.client.get(f"{URL}/languages").status_code == 200


def test_only_one_health_check_runs_at_a_time() -> None:
    started, release = threading.Event(), threading.Event()

    class SlowExecutor:
        def languages(self):
            return (Language.JAVASCRIPT,)

        def wait_ready(self, languages, timeout):
            return list(languages)

        def execute(self, request, *, publish=True):
            started.set()
            release.wait(5)
            return [CaseResult(status=CaseStatus.OK, stdout="45", engine="fake")]

    class NoJdk:
        def run_trusted_java(self, source):
            return None

        def isolation_mode(self):
            return "none"

    health = HealthService(SlowExecutor(), NoJdk(), cache=TTLCache(60, clock=FrozenClock()), is_linux=False)
    worker = threading.Thread(target=health.check)
    worker.start()
    assert started.wait(5)
    with pytest.raises(RateLimited):
        health.check(["python"])
    release.set()
    worker.join(5)
    assert health.check()["cached"] is True


def test_config_reads_every_setting() -> None:
    config = ExecutionConfig.from_env(Env({
        "CODELEAF_SANDBOX": "false", "CODELEAF_SANDBOX_CONCURRENCY": "8", "CODE_EXECUTION_TIMEOUT_SECONDS": "4",
        "CODE_COMPILE_TIMEOUT_SECONDS": "9", "CODE_BATCH_BUDGET_SECONDS": "20",
        "CODE_EXECUTION_OUTPUT_LIMIT_BYTES": "10", "CODELEAF_JAVA_ENGINE": "teavm", "CODELEAF_JAVA_SERVERS": "3",
        "CODELEAF_JAVA_HEAP": "256m", "CODELEAF_JAVA_C1_ONLY": "1", "CODELEAF_JDK_HOME": "/jdk",
        "JAVASCRIPT_EXECUTION_TIMEOUT_SECONDS": "60", "CODELEAF_CLANG_WARMUP_WAIT_SECONDS": "30",
        "CODELEAF_RUNTIME_DIR": "/rt", "CODELEAF_RUNTIME_CACHE": "/cache"}))
    assert not config.enabled and config.concurrency == 8
    assert (config.limits.run_timeout, config.limits.compile_timeout, config.limits.output_limit) == (4, 9, 4096)
    assert config.batch_budget_seconds == 20 and config.javascript_timeout == 10.0
    assert (config.java.engine, config.java.servers, config.java.heap, config.java.c1_only, config.java.jdk_home) \
        == ("teavm", 3, "256m", True, "/jdk")
    assert config.clang_warmup_wait == 30 and config.runtime_dir == Path("/rt") and config.cache_dir == Path("/cache")

    defaults = ExecutionConfig.from_env(Env({}))
    assert defaults.enabled and defaults.clang_warmup_wait is None and defaults.limits.output_limit == 1 << 20
    assert defaults.runtime_dir.name == "runtimes" and defaults.cache_dir.name == "codeleaf-runtimes"


# POST /executions/warmup ----------------------------------------------------------
def test_warmup_prepares_only_the_language_asked_for(harness: Harness, monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[Language] = []
    executor = harness.container.resolve(CodeExecutor)
    monkeypatch.setattr(executor, "wait_ready", lambda languages, timeout: asked.extend(languages) or list(languages))
    answer = harness.client.post(f"{URL}/warmup", json={"language": "Python3"})
    assert answer.json() == {"id": "python", "label": "Python", "ready": True}
    assert asked == [Language.PYTHON]


def test_warmup_without_the_runtime_is_not_an_error(harness: Harness) -> None:
    answer = harness.client.post(f"{URL}/warmup", json={"language": "python"})
    assert answer.status_code == 200 and answer.json()["ready"] is False


def test_warmup_checks_the_language_and_is_rate_limited(queue: InlineJobQueue, tmp_path: Path) -> None:
    harness = make(queue, tmp_path, settings={"rate_limits_enabled": True})
    assert harness.client.post(f"{URL}/warmup", json={"language": "cobol"}).status_code == 422
    answers = [harness.client.post(f"{URL}/warmup", json={"language": "js"}).status_code for _ in range(5)]
    assert answers[0] == 200 and answers[-1] == 429
