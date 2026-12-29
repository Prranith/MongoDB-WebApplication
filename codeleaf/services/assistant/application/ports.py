"""What the assistant use cases need from the outside world."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from codeleaf.services.assistant.domain.prompt import Prompt


@dataclass(frozen=True)
class ModelReply:
    text: str
    truncated: bool = False     # the model stopped at its output limit (or ran out of time) mid-answer


#: Receives the reply piece by piece while the model writes it. May raise to stop the call.
OnText = Callable[[str], None]


class AIProvider(Protocol):
    """One chat-completion backend (Strategy).

    ``complete`` returns the model's reply. With ``on_text`` a provider that can stream also hands the text on as
    it arrives (one that cannot simply returns the whole reply). It raises
    :class:`~codeleaf.services.assistant.domain.errors.ProviderHttpError` /
    :class:`~codeleaf.services.assistant.domain.errors.ProviderUnavailable`.
    """

    name: str

    def complete(self, prompt: Prompt, *, timeout: float, on_text: OnText | None = None) -> ModelReply: ...
