"""Groq: OpenAI-compatible chat completions."""

from __future__ import annotations

from contextlib import closing

import httpx

from codeleaf.services.assistant.application.ports import ModelReply, OnText
from codeleaf.services.assistant.config import GroqSettings
from codeleaf.services.assistant.domain.errors import ProviderUnavailable
from codeleaf.services.assistant.domain.prompt import Prompt
from codeleaf.services.assistant.infrastructure.http import post_json, stream_json

_REASONING_PREFIX = "openai/gpt-oss"


class GroqProvider:
    name = "groq"

    def __init__(self, settings: GroqSettings, client: httpx.Client, *, temperature: float, max_tokens: int,
                 user_agent: str) -> None:
        self._settings = settings
        self._client = client
        self._temperature = temperature
        self._max_tokens = max_tokens
        self._user_agent = user_agent

    def complete(self, prompt: Prompt, *, timeout: float, on_text: OnText | None = None) -> ModelReply:
        payload: dict = {
            "model": self._settings.model,
            "messages": [{"role": role, "content": content}
                         for role, content in (("system", prompt.system), ("user", prompt.user)) if content],
            "temperature": self._temperature,
            "max_tokens": self._max_tokens,
        }
        if self._settings.model.startswith(_REASONING_PREFIX):
            # Reasoning models spend output tokens thinking; keep that small so
            # a whole corrected file still fits.
            payload["reasoning_effort"] = "low"
        headers = {
            "Authorization": f"Bearer {self._settings.api_key}",
            "Accept": "application/json",
            "User-Agent": self._user_agent,
        }
        if on_text is not None:
            return self._stream(payload, {**headers, "Accept": "text/event-stream"}, timeout, on_text)
        body = post_json(self._client, self.name, self._settings.url, payload, headers=headers, timeout=timeout)
        text, finish = _choice(body, "message")
        return ModelReply(text, truncated=finish == "length")

    def _stream(self, payload: dict, headers: dict[str, str], timeout: float, on_text: OnText) -> ModelReply:
        pieces: list[str] = []
        finish = ""
        events = stream_json(self._client, self.name, self._settings.url, {**payload, "stream": True},
                             headers=headers, timeout=timeout)
        with closing(events):
            for event in events:
                if event.get("error"):
                    raise ProviderUnavailable(self.name, "error during the answer")
                if "message" in _first(event):          # answered in one piece after all
                    text, ended = _choice(event, "message")
                    finish = ended or "stop"
                else:
                    text, ended = _choice(event, "delta")
                    finish = ended or finish
                if text:
                    pieces.append(text)
                    on_text(text)
        # Without a finish reason the answer simply stopped arriving.
        return ModelReply("".join(pieces), truncated=finish in ("", "length") and bool(pieces))


def _first(body: dict) -> dict:
    choices = body.get("choices") or [{}]
    return choices[0] if isinstance(choices[0], dict) else {}


def _choice(body: dict, part: str) -> tuple[str, str]:
    """(text, finish reason) of the first choice."""
    choice = _first(body)
    return str((choice.get(part) or {}).get("content") or ""), str(choice.get("finish_reason") or "")
