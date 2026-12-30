"""Playground code runs, submitted through the shared job queue.

The API submits an ``execution.run`` job; the queue runs it right away when a
slot is free (the caller gets the result inline) or queues it (the caller
polls ``GET /api/v1/jobs/{id}``). The handler receives only the stored
payload, so it never touches the HTTP request.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import PurePath
from typing import Any

from codeleaf.common.errors import PayloadTooLarge, ValidationFailed
from codeleaf.contracts.execution import CaseResult, CodeExecutor, ExecutionRequest, Language
from codeleaf.contracts.jobs import JobContext, JobQueue, JobRejected, JobSpec, JobView, Priority

RUN_JOB_KIND = "execution.run"
MAX_SOURCE_BYTES = 256 * 1024
MAX_STDIN_BYTES = 64 * 1024
MAX_FILENAME_LENGTH = 255


def parse_language(name: str) -> Language:
    try:
        return Language.parse(name)
    except ValueError as exc:
        raise ValidationFailed(f"Unsupported language: {name}",
                               details={"fields": [{"field": "language", "message": "Unsupported language"}]}) from exc


@dataclass(frozen=True)
class RunCommand:
    language: Language
    source: str
    stdin: str = ""
    filename: str = ""

    @classmethod
    def create(cls, language: str, source: str, stdin: str = "", filename: str = "") -> RunCommand:
        parsed = parse_language(language)
        source, stdin = str(source or ""), str(stdin or "")
        if len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
            raise PayloadTooLarge("Source code is larger than 256 KB")
        if len(stdin.encode("utf-8")) > MAX_STDIN_BYTES:
            raise PayloadTooLarge("Standard input is larger than 64 KB")
        name = PurePath(str(filename or "").replace("\\", "/")).name[:MAX_FILENAME_LENGTH]
        return cls(parsed, source, stdin, name)

    def to_payload(self) -> dict[str, str]:
        return {"language": self.language.value, "source": self.source, "stdin": self.stdin,
                "filename": self.filename}

    @classmethod
    def from_payload(cls, payload: Mapping[str, Any]) -> RunCommand:
        try:
            return cls.create(str(payload.get("language") or ""), str(payload.get("source") or ""),
                              str(payload.get("stdin") or ""), str(payload.get("filename") or ""))
        except (ValidationFailed, PayloadTooLarge) as exc:
            raise JobRejected(exc.code, exc.message, exc.status) from exc

    def request(self) -> ExecutionRequest:
        # A playground .java file must be named after its public class, as with javac.
        return ExecutionRequest(language=self.language, source=self.source, stdins=(self.stdin,),
                                filename=self.filename,
                                enforce_filename=self.language is Language.JAVA and bool(self.filename))


def run_report(language: Language, result: CaseResult) -> dict[str, Any]:
    """The JSON body of a finished run (also the stored job result)."""
    return {"language": language.value, "status": result.status.value, "stdout": result.stdout,
            "stderr": result.stderr, "output": result.output, "exitCode": result.exit_code,
            "durationMs": result.duration_ms, "engine": result.engine}


class PlaygroundRuns:
    def __init__(self, queue: JobQueue, executor: CodeExecutor, *, wait_seconds: float) -> None:
        self._queue = queue
        self._executor = executor
        self._wait = wait_seconds

    def submit(self, command: RunCommand, owner: str) -> JobView:
        spec = JobSpec(kind=RUN_JOB_KIND, payload=command.to_payload(), owner=owner, priority=Priority.INTERACTIVE,
                       meta={"language": command.language.value})
        return self._queue.submit(spec, wait_seconds=self._wait)

    def handle(self, job: JobContext) -> dict[str, Any]:
        """Job handler for ``execution.run``. Idempotent: running code has no side effects."""
        command = RunCommand.from_payload(job.payload)
        outcome = self._executor.execute(command.request())
        if not outcome:
            raise JobRejected("EXECUTION_EMPTY", "Execution returned no result", 500)
        return run_report(command.language, outcome[0])
