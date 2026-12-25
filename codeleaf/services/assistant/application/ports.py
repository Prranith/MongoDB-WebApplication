"""What the assistant use cases need from the outside world."""

from __future__ import annotations

from typing import Protocol


class AIProvider(Protocol):
    """One chat-completion backend (Strategy).

    ``complete`` returns the model's text or raises
    :class:`~codeleaf.services.assistant.domain.errors.ProviderHttpError` /
    :class:`~codeleaf.services.assistant.domain.errors.ProviderUnavailable`.
    """

    name: str

    def complete(self, prompt: str, *, timeout: float) -> str: ...
