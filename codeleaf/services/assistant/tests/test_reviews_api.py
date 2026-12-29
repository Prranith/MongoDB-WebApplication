"""POST /api/v1/assistant/reviews end to end, with upstream providers mocked (no network)."""

from __future__ import annotations

import json
from collections.abc import Callable

import httpx

from codeleaf.app.testing import Harness

URL = "/api/v1/assistant/reviews"
GROQ_HOST = "api.groq.com"
GEMINI_HOST = "generativelanguage.googleapis.com"
REVIEW = {"summary": "s", "suggestion": "fix it", "corrected_code": "print(2)",
          "line_notes": [{"line": 1, "note": "use 2"}, "Line 3: shadowed name"]}


def groq_reply(content: str) -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})


def gemini_reply(text: str) -> httpx.Response:
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})


def make(handler: Callable[[httpx.Request], httpx.Response], env: dict[str, str] | None = None,
         **harness_kwargs) -> tuple[Harness, httpx.Client]:
    base = {"AI_MIN_INTERVAL_SECONDS": "0"}
    harness = Harness(services=["assistant"], env={**base, **(env or {})},
                      fakes={httpx.BaseTransport: httpx.MockTransport(handler)}, **harness_kwargs)
    return harness, harness.login_as("u-dev", name="Dev")


def test_signed_out_callers_get_a_review_like_the_classic_assistant() -> None:
    harness, _ = make(lambda r: groq_reply(json.dumps(REVIEW)), {"GROQ_API_KEY": "k"})
    response = harness.anonymous().post(URL, json={"code": "x"})
    assert response.status_code == 200
    assert response.json()["summary"] == "s"


def test_signed_out_callers_without_a_provider_get_503() -> None:
    harness, _ = make(lambda r: groq_reply("{}"))
    response = harness.anonymous().post(URL, json={"code": "x"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "AI_NOT_CONFIGURED"


def test_signed_out_callers_are_still_rate_limited() -> None:
    harness, _ = make(lambda r: groq_reply(json.dumps(REVIEW)), {"GROQ_API_KEY": "k"},
                      settings={"rate_limits_enabled": True})
    client = harness.anonymous()
    codes = [client.post(URL, json={"code": "x"}).status_code for _ in range(12)]
    assert codes[:3] == [200, 200, 200] and 429 in codes


def test_missing_provider_configuration_is_503() -> None:
    _, client = make(lambda r: groq_reply("{}"))
    response = client.post(URL, json={"code": "print(1)"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "AI_NOT_CONFIGURED"


def test_groq_request_shape_and_parsed_review() -> None:
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["headers"] = request.headers
        seen["payload"] = json.loads(request.content)
        seen["url"] = str(request.url)
        return groq_reply("```json\n" + json.dumps(REVIEW) + "\n```")

    _, client = make(handler, {"GROQ_API_KEY": "gsk_test"})
    response = client.post(URL, json={"code": "print(1)", "language": "python", "instruction": "Make it 2",
                                      "autoFix": True})

    assert response.status_code == 200
    assert response.json() == {"provider": "groq", "summary": "s", "suggestion": "fix it",
                               "correctedCode": "print(2)",
                               "lineNotes": [{"line": 1, "note": "use 2"}, {"line": 3, "note": "shadowed name"}]}
    assert seen["url"] == "https://api.groq.com/openai/v1/chat/completions"
    assert seen["headers"]["authorization"] == "Bearer gsk_test"
    assert "python" not in seen["headers"]["user-agent"].lower()   # Cloudflare 1010 rejects library agents
    payload = seen["payload"]
    assert payload["model"] == "openai/gpt-oss-120b" and payload["reasoning_effort"] == "low"
    assert payload["temperature"] == 0.2 and payload["max_tokens"] == 4096
    assert '"Make it 2"' in payload["messages"][0]["content"]


def test_corrected_code_is_dropped_unless_auto_fix() -> None:
    _, client = make(lambda r: groq_reply(json.dumps(REVIEW)), {"GROQ_API_KEY": "k"})
    assert client.post(URL, json={"code": "print(1)"}).json()["correctedCode"] == ""


def test_upstream_http_error_names_provider_and_status_but_never_the_key() -> None:
    _, client = make(lambda r: httpx.Response(403, text="error code: 1010 gsk_secret_value"),
                     {"AI_PROVIDER": "groq", "GROQ_API_KEY": "gsk_secret_value"})
    response = client.post(URL, json={"code": "print(1)", "language": "python"})
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "UPSTREAM_FAILED"
    assert "groq: HTTP 403" in response.text and "gsk_secret_value" not in response.text


def test_a_slow_first_provider_falls_back_within_one_budget() -> None:
    timeouts: dict[str, float] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        timeouts[request.url.host] = request.extensions["timeout"]["read"]
        if request.url.host == GEMINI_HOST:
            raise httpx.ReadTimeout("The read operation timed out", request=request)
        return groq_reply(json.dumps(REVIEW))

    _, client = make(handler, {"AI_PROVIDER": "auto", "AI_PROVIDER_FALLBACKS": "gemini,groq",
                               "GEMINI_API_KEY": "g-key", "GROQ_API_KEY": "q-key"})
    response = client.post(URL, json={"code": "print(1)"})

    assert response.status_code == 200 and response.json()["provider"] == "groq"
    assert timeouts[GEMINI_HOST] <= 30           # AI_TIMEOUT_SECONDS
    assert timeouts[GEMINI_HOST] <= 50 - 12      # leaves time for the fallback
    assert timeouts[GROQ_HOST] <= 50             # AI_TOTAL_BUDGET_SECONDS


def test_all_providers_timing_out_is_503() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out", request=request)

    _, client = make(handler, {"AI_PROVIDER_FALLBACKS": "groq,gemini", "GEMINI_API_KEY": "g", "GROQ_API_KEY": "q"})
    response = client.post(URL, json={"code": "print(1)"})
    assert response.status_code == 503
    assert response.json()["error"]["details"]["attempts"] == ["groq: timed out", "gemini: timed out"]


def test_groq_is_the_only_provider_by_default_even_with_a_gemini_key() -> None:
    hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hosts.append(request.url.host)
        return httpx.Response(500)

    _, client = make(handler, {"GROQ_API_KEY": "q", "GEMINI_API_KEY": "g"})
    client.post(URL, json={"code": "print(1)"})
    assert hosts == [GROQ_HOST]


def test_gemini_only_when_selected() -> None:
    _, client = make(lambda r: gemini_reply(json.dumps(REVIEW)), {"AI_PROVIDER": "gemini", "GEMINI_API_KEY": "g"})
    assert client.post(URL, json={"code": "print(1)"}).json()["provider"] == "gemini"


def test_unparseable_replies_become_the_suggestion() -> None:
    _, client = make(lambda r: groq_reply("Looks fine to me."), {"GROQ_API_KEY": "k"})
    body = client.post(URL, json={"code": "print(1)"}).json()
    assert body["summary"] == "AI review" and body["suggestion"] == "Looks fine to me." and body["lineNotes"] == []


def test_input_limits() -> None:
    _, client = make(lambda r: groq_reply("{}"), {"GROQ_API_KEY": "k"})
    too_big = client.post(URL, json={"code": "x" * 120_001})
    assert too_big.status_code == 413 and too_big.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"
    assert client.post(URL, json={"code": "   "}).status_code == 422
    assert client.post(URL, json={"code": "x", "instruction": "y" * 2001}).status_code == 422


def test_reviews_are_rate_limited() -> None:
    _, client = make(lambda r: groq_reply("{}"), {"GROQ_API_KEY": "k"}, settings={"rate_limits_enabled": True})
    # How many pass depends on the load (see common/load.py): at least the declared burst, never unlimited.
    statuses = [client.post(URL, json={"code": "print(1)"}).status_code for _ in range(12)]
    assert statuses[:3] == [200, 200, 200] and statuses[-1] == 429
