"""Google Gemini: generateContent."""

from __future__ import annotations

import httpx

from codeleaf.services.assistant.application.ports import ModelReply, OnText
from codeleaf.services.assistant.config import GeminiSettings
from codeleaf.services.assistant.domain.errors import ProviderHttpError
from codeleaf.services.assistant.domain.prompt import Prompt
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

    def complete(self, prompt: Prompt, *, timeout: float, on_text: OnText | None = None) -> ModelReply:
        # Answers in one piece: ``on_text`` is not needed to honour the port.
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
        text = "".join(str(part.get("text", "")) for part in parts if isinstance(part, dict))
        return ModelReply(text, truncated=(candidates[0] or {}).get("finishReason") == "MAX_TOKENS")

    def _send(self, prompt: Prompt, timeout: float, *, thinking_off: bool) -> dict:
        generation: dict = {"temperature": self._temperature, "maxOutputTokens": self._max_tokens}
        if thinking_off:
            generation["thinkingConfig"] = {"thinkingBudget": 0}
        url = f"{self._settings.base_url}/models/{self._settings.model}:generateContent"
        headers = {"X-goog-api-key": self._settings.api_key, "User-Agent": self._user_agent}
        payload: dict = {"contents": [{"parts": [{"text": prompt.user}]}], "generationConfig": generation}
        if prompt.system:
            payload["systemInstruction"] = {"parts": [{"text": prompt.system}]}
        return post_json(self._client, self.name, url, payload, headers=headers, timeout=timeout)
