"""Calling a handler and classifying what happened (shared by queued and inline runs)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from codeleaf.common import progress
from codeleaf.common.logging import get_logger
from codeleaf.contracts.jobs import JobContext, JobError, JobHandler
from codeleaf.services.jobs.application.registry import HandlerRegistry
from codeleaf.services.jobs.domain.policies import FailurePolicy, ResultCodec, unknown_kind

log = get_logger(__name__)


@dataclass(frozen=True)
class Attempt:
    """The result of one handler call. Exactly one of the three is set:
    a stored result, a permanent ``error``, or a transient ``crash``."""

    result_json: str | None = None
    result: Any = None
    error: JobError | None = None
    crash: str | None = None

    @property
    def succeeded(self) -> bool:
        return self.error is None and self.crash is None


class HandlerInvoker:
    """Runs a handler in the calling thread.

    The caller's own job keeps the caller's progress reporter (so an NDJSON
    stream shows its progress). A job run on someone else's behalf while
    helping drain the queue runs with progress switched off, so its events
    never leak into this caller's stream.
    """

    def invoke(self, handler: JobHandler, context: JobContext, *, report_progress: bool) -> Any:
        if report_progress:
            return handler(context)
        token = progress.activate(None)  # type: ignore[arg-type]  # None = no reporter
        try:
            return handler(context)
        finally:
            progress.deactivate(token)


class HandlerExecutor:
    def __init__(self, registry: HandlerRegistry, *, invoker: HandlerInvoker | None = None,
                 codec: ResultCodec | None = None, failures: FailurePolicy | None = None) -> None:
        self._registry = registry
        self._invoker = invoker or HandlerInvoker()
        self._codec = codec or ResultCodec()
        self._failures = failures or FailurePolicy()

    def execute(self, context: JobContext, *, report_progress: bool) -> Attempt:
        handler = self._registry.get(context.kind)
        if handler is None:
            return Attempt(error=unknown_kind(context.kind))
        try:
            value = self._invoker.invoke(handler, context, report_progress=report_progress)
        except Exception as exc:  # noqa: BLE001 - classified below; never escapes a run
            permanent = self._failures.permanent_error(exc)
            if permanent is not None:
                return Attempt(error=permanent)
            log.warning("job_handler_crashed", job_id=context.job_id, kind=context.kind, attempt=context.attempt,
                        exc_info=True)
            return Attempt(crash=self._failures.describe(exc))
        try:
            text, normalised = self._codec.normalise(value)
        except ValueError as exc:
            log.warning("job_result_rejected", job_id=context.job_id, kind=context.kind, reason=str(exc))
            return Attempt(error=self._codec.failure(exc))
        return Attempt(result_json=text, result=normalised)
