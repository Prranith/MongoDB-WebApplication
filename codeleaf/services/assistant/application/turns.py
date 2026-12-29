"""One conversation turn: ask the model, stream its words, and turn its edits into a corrected file.

Every step reported through ``codeleaf.common.progress`` is something that is
happening at that moment. ``stage`` tells the client what kind of step it is:

=========  =========================================================  ==============================
stage      when                                                       detail
=========  =========================================================  ==============================
accepted   the request passed its checks
read       the file (or the lines around the selection) was prepared  "24 lines", "lines 4-90 of 900"
queue      every model slot is taken: the request waits for one
model      the request is with the model; nothing has come back yet
restart    another provider starts over: drop the text so far
reply      the model wrote prose                                      the new piece of text
edit       the model started writing a change                         its number
apply      the finished changes are being placed in the file
=========  =========================================================  ==============================
"""

from __future__ import annotations

from collections.abc import Callable, Iterable

from codeleaf.common import progress
from codeleaf.common.logging import get_logger
from codeleaf.services.assistant.application.fallback import FallbackChain
from codeleaf.services.assistant.domain.edits import EditOutcome, apply_edits
from codeleaf.services.assistant.domain.errors import (
    AllProvidersUnavailable,
    AssistantBusy,
    AssistantUnavailable,
    ProviderRejected,
    TooMuchToRead,
    TurnCancelled,
)
from codeleaf.services.assistant.domain.prompt import TurnPromptBuilder
from codeleaf.services.assistant.domain.reply import EditStarted, Event, Prose, ReplyScanner
from codeleaf.services.assistant.domain.turn import Mode, TurnRequest, TurnResult

log = get_logger(__name__)


class TurnService:
    def __init__(self, chain: FallbackChain, prompts: TurnPromptBuilder) -> None:
        self._chain = chain
        self._prompts = prompts

    def reply(self, request: TurnRequest, *, cancelled: Callable[[], bool] = lambda: False) -> TurnResult:
        """Blocking: call from a worker thread, never on the event loop."""
        progress.report(0.02, "Request accepted", stage="accepted")
        if request.has_file:
            progress.report(0.05, f"Read {request.filename}", _extent(request), "read")
        prompt = self._prompts.build(request)
        listener = _Listener(edits=request.mode is Mode.EDIT, cancelled=cancelled)
        try:
            completion = self._chain.complete(prompt, on_text=listener.text, on_wait=listener.waiting,
                                              on_call=listener.called)
        except ProviderRejected as error:
            log.warning("ai_turn_rejected", status=error.provider_status)
            if error.provider_status == 429:
                raise AssistantBusy(error.retry_after) from error
            raise (TooMuchToRead() if error.provider_status == 413 else AssistantUnavailable()) from error
        except AllProvidersUnavailable as error:
            busy = all(attempt.endswith(": busy") for attempt in error.details["attempts"])
            raise (AssistantBusy() if busy else AssistantUnavailable()) from error
        scanner = listener.finish(completion.text)
        outcome = self._apply(request, scanner)
        if not scanner.prose and not scanner.blocks:
            raise AssistantUnavailable()
        log.info("ai_turn_completed", provider=completion.provider, mode=request.mode.value,
                 language=request.language, code_chars=len(request.code), applied=outcome.applied,
                 rejected=len(outcome.rejected), truncated=completion.truncated)
        return TurnResult(
            provider=completion.provider, reply=scanner.prose,
            code=request.restore_newlines(outcome.code) if outcome.applied else "",
            applied=outcome.applied, rejected=outcome.rejected, truncated=completion.truncated)

    @staticmethod
    def _apply(request: TurnRequest, scanner: ReplyScanner) -> EditOutcome:
        if not scanner.blocks:
            return EditOutcome(request.code, 0, ())
        count = len(scanner.blocks)
        progress.report(0.95, "Preparing the diff", f"{count} change{'' if count == 1 else 's'}", "apply")
        return apply_edits(request.code, scanner.blocks, request.selection, excerpt=request.is_excerpt)


def _extent(request: TurnRequest) -> str:
    total = request.line_count
    if request.is_excerpt:
        start, end = request.window()
        return f"lines {start}\u2013{end} of {total}"
    return "1 line" if total == 1 else f"{total} lines"


class _Listener:
    """Feeds the arriving text to a scanner and reports what it finds."""

    def __init__(self, *, edits: bool, cancelled: Callable[[], bool]) -> None:
        self._edits = edits
        self._cancelled = cancelled
        self._received = 0
        self._scanner = ReplyScanner(edits=edits)

    def text(self, piece: str) -> None:
        if self._cancelled():
            raise TurnCancelled()
        self._received += len(piece)
        self._report(self._scanner.feed(piece))

    def waiting(self) -> None:
        progress.report(0.07, "Waiting in line", stage="queue")

    def called(self, restart: bool) -> None:
        if self._cancelled():               # the user left while the request was in line
            raise TurnCancelled()
        if restart:
            self._received = 0
            self._scanner = ReplyScanner(edits=self._edits)
        progress.report(0.1, "Waiting for the model", stage="restart" if restart else "model")

    def finish(self, whole: str) -> ReplyScanner:
        """``whole`` is the complete reply; a provider that does not stream delivers all of it here."""
        if self._cancelled():
            raise TurnCancelled()
        self._report(self._scanner.feed(whole[self._received:]))
        self._report(self._scanner.finish())
        return self._scanner

    @staticmethod
    def _report(events: Iterable[Event]) -> None:
        for event in events:
            if isinstance(event, Prose):
                progress.report(0.5, "Writing the answer", event.text, "reply")
            elif isinstance(event, EditStarted):
                progress.report(0.7, f"Writing change {event.number}", str(event.number), "edit")
