"""POST /api/ai/chat: the classic form of an assistant turn. (/api/ai/editor-assist: see test_auth_misc.)"""

from __future__ import annotations

import json

import httpx

from codeleaf.app.testing import Harness

REPLY = {"choices": [{"message": {"content": "Fixed.\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE"}}]}


def make(response: httpx.Response, **settings):
    return Harness(["assistant", "classic_api"], env={"AI_MIN_INTERVAL_SECONDS": "0", "GROQ_API_KEY": "k"},
                   fakes={httpx.BaseTransport: httpx.MockTransport(lambda request: response)},
                   settings=settings or None).anonymous()


def test_chat_json_and_stream_carry_the_same_answer() -> None:
    client = make(httpx.Response(200, json=REPLY))
    body = {"message": "fix", "mode": "edit", "code": "\na\n", "filename": "a.py"}
    expected = {"status": "ok", "provider": "groq", "reply": "Fixed.", "code": "\nb\n", "applied": 1, "rejected": [],
                "truncated": False}
    assert client.post("/api/ai/chat", json=body).json() == expected

    streamed = client.post("/api/ai/chat", json=body, headers={"accept": "application/x-ndjson"})
    events = [json.loads(line) for line in streamed.text.splitlines()]
    assert events[-1] == {"type": "result", "httpStatus": 200, "data": expected}
    assert {"read", "model", "reply", "edit", "apply"} <= {event.get("stage") for event in events}


def test_chat_refusals_say_when_to_try_again() -> None:
    client = make(httpx.Response(429, headers={"retry-after": "9"}))
    busy = client.post("/api/ai/chat", json={"message": "hi", "code": "x"})
    assert busy.status_code == 503 and busy.json()["code"] == "AI_BUSY" and busy.json()["retryAfter"] == 9

    limited = make(httpx.Response(200, json=REPLY), rate_limits_enabled=True)
    answers = [limited.post("/api/ai/chat", json={"message": "hi"}, headers={"accept": "application/x-ndjson"})
               for _ in range(20)]
    last = json.loads(answers[-1].text.splitlines()[-1])
    assert last["httpStatus"] == 429 and last["data"]["code"] == "RATE_LIMITED" and last["data"]["retryAfter"] > 0
