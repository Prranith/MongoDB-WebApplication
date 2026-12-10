"""The workspace coding assistant: Groq request shape and error reporting (no network)."""

import io
import json
from unittest.mock import patch
from urllib.error import HTTPError

from api.index import app
from api.routes import ai_routes

client = app.test_client()
app.testing = True


class _Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_groq_request_has_a_browser_style_user_agent_a_current_model_and_the_bearer_key(monkeypatch):
    monkeypatch.delenv("GROQ_MODEL", raising=False)
    seen = {}

    def fake_urlopen(request, timeout=0):
        seen["headers"] = {k.lower(): v for k, v in request.header_items()}
        seen["payload"] = json.loads(request.data)
        return _Response(json.dumps({"choices": [{"message": {"content": "ok"}}]}).encode())

    with patch.object(ai_routes, "urlopen", fake_urlopen):
        assert ai_routes._call_groq("gsk_test", "hello") == "ok"
    assert seen["headers"]["authorization"] == "Bearer gsk_test"
    assert "urllib" not in seen["headers"]["user-agent"].lower()      # Cloudflare rejects Python-urllib (403 / 1010)
    assert seen["payload"]["model"] == "openai/gpt-oss-120b" and seen["payload"]["reasoning_effort"] == "low"


def test_a_provider_failure_names_the_provider_and_status_but_never_the_key(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "groq")
    monkeypatch.setenv("GROQ_API_KEY", "gsk_secret_value")
    monkeypatch.setenv("EXAM_AUTH_REQUIRED", "0")

    def refuse(request, timeout=0):
        raise HTTPError(request.full_url, 403, "Forbidden", {}, io.BytesIO(b"error code: 1010"))

    with patch.object(ai_routes, "urlopen", refuse), patch.object(ai_routes, "_MIN_INTERVAL_SECONDS", 0):
        res = client.post("/api/ai/editor-assist", json={"code": "print(1)", "language": "python"})
    assert res.status_code == 503
    text = res.get_data(as_text=True)
    assert "groq: HTTP 403" in text and "gsk_secret_value" not in text


def test_the_assistant_reports_a_missing_provider_key(monkeypatch):
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    res = client.post("/api/ai/editor-assist", json={"code": "print(1)", "language": "python"})
    assert res.status_code == 503 and "No AI provider is configured" in res.get_json()["error"]


def test_a_slow_first_provider_falls_back_to_the_next_within_one_budget(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "auto")
    monkeypatch.setenv("AI_PROVIDER_FALLBACKS", "gemini,groq")
    monkeypatch.setenv("GEMINI_API_KEY", "g-key")
    monkeypatch.setenv("GROQ_API_KEY", "q-key")
    timeouts = {}

    def fake_urlopen(request, timeout=0):
        timeouts[request.full_url.split("/")[2]] = timeout
        if "googleapis" in request.full_url:
            raise TimeoutError("The read operation timed out")
        content = json.dumps({"summary": "s", "suggestion": "fix it", "corrected_code": "", "line_notes": []})
        return _Response(json.dumps({"choices": [{"message": {"content": content}}]}).encode())

    with patch.object(ai_routes, "urlopen", fake_urlopen), patch.object(ai_routes, "_MIN_INTERVAL_SECONDS", 0):
        res = client.post("/api/ai/editor-assist", json={"code": "print(1)", "language": "python"})
    assert res.status_code == 200 and res.get_json()["provider"] == "groq"
    assert timeouts["generativelanguage.googleapis.com"] <= ai_routes._REQUEST_TIMEOUT_SECONDS
    # The first provider cannot use the time reserved for the fallback.
    assert timeouts["generativelanguage.googleapis.com"] <= ai_routes._TOTAL_BUDGET_SECONDS - 12
    assert timeouts["api.groq.com"] <= ai_routes._TOTAL_BUDGET_SECONDS


def test_gemini_is_asked_without_thinking_and_retried_plainly_if_the_model_rejects_that():
    bodies = []

    def fake_urlopen(request, timeout=0):
        payload = json.loads(request.data)
        bodies.append(payload["generationConfig"])
        if "thinkingConfig" in payload["generationConfig"]:
            raise HTTPError(request.full_url, 400, "Bad Request", {}, io.BytesIO(b"{}"))
        return _Response(json.dumps({"candidates": [{"content": {"parts": [{"text": "done"}]}}]}).encode())

    with patch.object(ai_routes, "urlopen", fake_urlopen):
        assert ai_routes._call_gemini("k", "hi", timeout=10) == "done"
    assert "thinkingConfig" in bodies[0] and "thinkingConfig" not in bodies[1]


def test_groq_is_the_only_provider_by_default_even_if_a_gemini_key_exists(monkeypatch):
    monkeypatch.delenv("AI_PROVIDER", raising=False)
    monkeypatch.delenv("AI_PROVIDER_FALLBACKS", raising=False)
    monkeypatch.setenv("GROQ_API_KEY", "q-key")
    monkeypatch.setenv("GEMINI_API_KEY", "g-key")
    assert [name for name, _, _ in ai_routes._provider_attempts()] == ["groq"]
