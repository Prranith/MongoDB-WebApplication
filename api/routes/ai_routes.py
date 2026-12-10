"""Secure, throttled AI assistance for the normal workspace editor."""

import json
import os
import re
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from flask import Blueprint, jsonify, request


ai_bp = Blueprint("ai_bp", __name__)

_MAX_CONCURRENT = max(1, int(os.getenv("GEMINI_MAX_CONCURRENT", "2")))
_MIN_INTERVAL_SECONDS = max(0.0, float(os.getenv("GEMINI_MIN_INTERVAL_SECONDS", "1.5")))
_REQUEST_TIMEOUT_SECONDS = max(
    10,
    int(os.getenv("AI_TIMEOUT_SECONDS", os.getenv("GEMINI_TIMEOUT_SECONDS", "30"))),
)
_TOTAL_BUDGET_SECONDS = max(15, int(os.getenv("AI_TOTAL_BUDGET_SECONDS", "50")))
_request_slots = threading.BoundedSemaphore(_MAX_CONCURRENT)
_rate_lock = threading.Lock()
_last_request_at = 0.0


def _wait_for_slot():
    if not _request_slots.acquire(timeout=_REQUEST_TIMEOUT_SECONDS):
        raise TimeoutError("AI assistance is busy. Please try again in a moment.")
    global _last_request_at
    try:
        with _rate_lock:
            wait_for = _MIN_INTERVAL_SECONDS - (time.monotonic() - _last_request_at)
            if wait_for > 0:
                time.sleep(wait_for)
            _last_request_at = time.monotonic()
    except Exception:
        _request_slots.release()
        raise


def _release_slot():
    _request_slots.release()


def _extract_json(text):
    cleaned = str(text or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE)
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start >= 0 and end > start:
            try:
                return json.loads(cleaned[start:end + 1])
            except json.JSONDecodeError:
                pass
    return None


def _call_gemini(api_key, prompt, timeout=None):
    endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent"
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        # Thinking is switched off: it is the main cause of slow replies, and a
        # code review does not need it.
        "generationConfig": {"temperature": 0.2, "maxOutputTokens": 4096, "thinkingConfig": {"thinkingBudget": 0}},
    }

    def send(data):
        req = Request(
            endpoint,
            data=json.dumps(data).encode("utf-8"),
            headers={"Content-Type": "application/json", "X-goog-api-key": api_key},
            method="POST",
        )
        with urlopen(req, timeout=timeout or _REQUEST_TIMEOUT_SECONDS) as response:
            return json.loads(response.read().decode("utf-8"))

    try:
        body = send(payload)
    except HTTPError as exc:
        if exc.code != 400:
            raise
        # A model that rejects the thinking setting: ask again without it.
        payload["generationConfig"].pop("thinkingConfig", None)
        body = send(payload)
    return "".join(
        part.get("text", "")
        for part in body.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        if isinstance(part, dict)
    )


def _call_groq(api_key, prompt, timeout=None):
    """Call Groq's OpenAI-compatible chat endpoint without adding an SDK dependency."""
    endpoint = os.getenv(
        "GROQ_BASE_URL",
        "https://api.groq.com/openai/v1/chat/completions",
    ).rstrip("/")
    # llama-3.3-70b-versatile has been retired on Groq; override with GROQ_MODEL.
    model = os.getenv("GROQ_MODEL", "").strip() or "openai/gpt-oss-120b"
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0.2,
        "max_tokens": 4096,
    }
    if model.startswith("openai/gpt-oss"):
        # Reasoning models spend output tokens thinking; keep that small so the
        # reply (a whole corrected file) is not cut off.
        payload["reasoning_effort"] = "low"
    req = Request(
        endpoint,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Authorization": f"Bearer {api_key}",
            # Groq sits behind Cloudflare, which rejects Python's default
            # "Python-urllib" User-Agent with HTTP 403 (error code 1010).
            "User-Agent": "CodeLeaf/1.0 (+https://codeleaf-org.vercel.app)",
        },
        method="POST",
    )
    with urlopen(req, timeout=timeout or _REQUEST_TIMEOUT_SECONDS) as response:
        body = json.loads(response.read().decode("utf-8"))
    return str(
        body.get("choices", [{}])[0].get("message", {}).get("content", "")
    )


def _provider_attempts():
    configured = os.getenv("AI_PROVIDER", "auto").strip().lower()
    if configured == "auto":
        # Groq only by default; add Gemini explicitly with AI_PROVIDER_FALLBACKS=groq,gemini.
        names = os.getenv("AI_PROVIDER_FALLBACKS", "groq").split(",")
    else:
        names = [configured]
    attempts = []
    for name in names:
        provider = name.strip().lower()
        if provider == "gemini":
            key = os.getenv("GEMINI_API_KEY", "").strip()
            if key:
                attempts.append(("gemini", key, _call_gemini))
        elif provider == "groq":
            key = os.getenv("GROQ_API_KEY", "").strip()
            if key:
                attempts.append(("groq", key, _call_groq))
    return attempts


@ai_bp.route("/api/ai/editor-assist", methods=["POST"])
def editor_assist():
    body = request.get_json(silent=True) or {}
    code = str(body.get("code", ""))
    language = str(body.get("language", "mongodb"))[:40]
    filename = str(body.get("filename", "Untitled"))[:180]
    request_text = str(body.get("request", "Review this code and suggest improvements."))[:2000]
    auto_fill = bool(body.get("autoFill", False))

    if not code.strip():
        return jsonify({"status": "error", "error": "Open a file or write code before asking CodeLeaf AI."}), 400
    if len(code) > 120000:
        return jsonify({"status": "error", "error": "This file is too large for one AI context window."}), 413
    attempts = _provider_attempts()
    if not attempts:
        return jsonify({
            "status": "error",
            "error": "No AI provider is configured. Set GEMINI_API_KEY or GROQ_API_KEY on the server.",
        }), 503

    output_contract = (
        '{"summary":"short explanation","suggestion":"actionable advice",'
        '"corrected_code":"full corrected file or empty string","line_notes":["line-specific note"]}'
    )
    prompt = f"""You are CodeLeaf AI, a careful coding assistant inside a dark professional IDE.
Review the complete file below. The user request is: {request_text}
Language: {language}
Filename: {filename}
Autofill is {'ON' if auto_fill else 'OFF'}.
Return ONLY valid JSON matching this exact shape: {output_contract}
Never invent APIs or remove working behavior. If the code is already correct, use an empty corrected_code.
When autofill is ON and a safe correction is possible, corrected_code must contain the complete corrected file.
When autofill is OFF, always leave corrected_code empty.

COMPLETE FILE:
```{language}
{code}
```"""

    try:
        raw = ""
        provider_used = ""
        provider_errors = []
        started = time.monotonic()
        for position, (provider, api_key, caller) in enumerate(attempts):
            # The serverless function is cut off at 60 s, so the providers share
            # one budget: a slow first provider may not use up the fallback's time.
            remaining = _TOTAL_BUDGET_SECONDS - (time.monotonic() - started)
            if remaining < 5:
                provider_errors.append(f"{provider}: skipped, out of time")
                continue
            later = len(attempts) - position - 1
            per_call = remaining if not later else min(remaining - 12, _REQUEST_TIMEOUT_SECONDS)
            acquired = False
            try:
                _wait_for_slot()
                acquired = True
                raw = caller(api_key, prompt, timeout=max(5, per_call))
                provider_used = provider
                break
            except HTTPError as exc:
                provider_errors.append(f"{provider}: HTTP {exc.code}")
            except (URLError, TimeoutError) as exc:
                provider_errors.append(f"{provider}: {exc}")
            finally:
                if acquired:
                    _release_slot()
        if not provider_used:
            # Names the provider and status only (never the key or the response body).
            raise TimeoutError("All configured AI providers are temporarily unavailable (" + "; ".join(provider_errors) + ").")
        parsed = _extract_json(raw)
        if not isinstance(parsed, dict):
            parsed = {"summary": "AI review", "suggestion": raw.strip(), "corrected_code": "", "line_notes": []}
        corrected = str(parsed.get("corrected_code", "")) if auto_fill else ""
        return jsonify({
            "status": "ok",
            "provider": provider_used,
            "summary": str(parsed.get("summary", "")),
            "suggestion": str(parsed.get("suggestion", "")),
            "corrected_code": corrected,
            "line_notes": parsed.get("line_notes", []) if isinstance(parsed.get("line_notes", []), list) else [],
        })
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:500]
        return jsonify({"status": "error", "error": f"AI request failed ({exc.code}).", "detail": detail}), 502
    except (URLError, TimeoutError) as exc:
        return jsonify({"status": "error", "error": f"AI assistance is temporarily unavailable: {exc}"}), 503
    except Exception as exc:
        return jsonify({"status": "error", "error": "AI assistance failed. Please try again."}), 500
