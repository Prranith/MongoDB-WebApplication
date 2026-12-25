"""Google Gemini: generateContent."""

from __future__ import annotations

import httpx

from codeleaf.services.assistant.config import GeminiSettings
from codeleaf.services.assistant.domain.errors import ProviderHttpError
from codeleaf.services.assistant.infrastructure.http import post_json


class GeminiProvider:
    name = "gemini"

    def __init__(self, settings: GeminiSettings, client: httpx.Client, *, temperature: float, max_tokens: int,
                 user_agent: str) -> None:
        self._settings = settings
        self._client = client
        self._temperature = temperature
        self._max_tokens = max_tokens
        self._user_agent = user_agent

    def complete(self, prompt: str, *, timeout: float) -> str:
        # Thinking is switched off: it is the main cause of slow replies and a
        # review does not need it. Models that reject the setting answer 400,
        # so ask once more without it.
        try:
            body = self._send(prompt, timeout, thinking_off=True)
        except ProviderHttpError as error:
            if error.status != 400:
                raise
            body = self._send(prompt, timeout, thinking_off=False)
        candidates = body.get("candidates") or [{}]
        parts = ((candidates[0] or {}).get("content") or {}).get("parts") or []
        return "".join(str(part.get("text", "")) for part in parts if isinstance(part, dict))

    def _send(self, prompt: str, timeout: float, *, thinking_off: bool) -> dict:
        generation: dict = {"temperature": self._temperature, "maxOutputTokens": self._max_tokens}
        if thinking_off:
            generation["thinkingConfig"] = {"thinkingBudget": 0}
        url = f"{self._settings.base_url}/models/{self._settings.model}:generateContent"
        headers = {"X-goog-api-key": self._settings.api_key, "User-Agent": self._user_agent}
        payload = {"contents": [{"parts": [{"text": prompt}]}], "generationConfig": generation}
        return post_json(self._client, self.name, url, payload, headers=headers, timeout=timeout)
