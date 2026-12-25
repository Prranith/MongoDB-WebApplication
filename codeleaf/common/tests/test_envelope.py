from __future__ import annotations

import asyncio
import json

from codeleaf.common.http.envelope import error_body, internal_error_body, send_json


def test_error_body_includes_details_only_when_given() -> None:
    assert error_body("NOT_FOUND", "Gone") == {"error": {"code": "NOT_FOUND", "message": "Gone"}}
    assert error_body("VALIDATION_FAILED", "Bad", {"fields": []}) == \
        {"error": {"code": "VALIDATION_FAILED", "message": "Bad", "details": {"fields": []}}}
    assert error_body("X", "y", {}) == {"error": {"code": "X", "message": "y", "details": {}}}


def test_internal_error_body_is_fresh_each_time() -> None:
    first = internal_error_body()
    first["error"]["code"] = "CHANGED"
    assert internal_error_body() == {"error": {"code": "INTERNAL", "message": "Something went wrong on our side."}}


def test_send_json_writes_start_then_body() -> None:
    sent: list[dict] = []

    async def send(message) -> None:
        sent.append(message)

    asyncio.run(send_json(send, 409, error_body("BUSY", "Wait"), extra_headers=[(b"retry-after", b"1")]))

    start, body = sent
    payload = json.dumps({"error": {"code": "BUSY", "message": "Wait"}}).encode()
    assert start == {"type": "http.response.start", "status": 409,
                     "headers": [(b"content-type", b"application/json"),
                                 (b"content-length", str(len(payload)).encode()), (b"retry-after", b"1")]}
    assert body == {"type": "http.response.body", "body": payload}
