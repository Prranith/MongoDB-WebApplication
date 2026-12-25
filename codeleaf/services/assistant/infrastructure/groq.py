"""Groq: OpenAI-compatible chat completions."""

from __future__ import annotations

import httpx

from codeleaf.services.assistant.config import GroqSettings
from codeleaf.services.assistant.infrastructure.http import post_json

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

    def complete(self, prompt: str, *, timeout: float) -> str:
        payload: dict = {
            "model": self._settings.model,
            "messages": [{"role": "user", "content": prompt}],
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
        body = post_json(self._client, self.name, self._settings.url, payload, headers=headers, timeout=timeout)
        choices = body.get("choices") or [{}]
        message = (choices[0] or {}).get("message") or {}
        return str(message.get("content") or "")
