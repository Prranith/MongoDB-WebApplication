"""The gateway the classic routes use to reach the versioned API (Anti-Corruption Layer).

The classic browser app (``web/``) speaks the original ``/api/...`` routes and
response shapes. Each classic route is a thin translation: it calls one or more
``/api/v1`` routes in-process through this gateway and reshapes the answer.

Going through HTTP (in-process, over ASGI) rather than calling service objects
keeps this adapter coupled only to the public v1 contract: services can change
their internals freely, and removing this package removes the classic API.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

#: Request headers carried to the v1 call (identity, client and CSRF context).
FORWARDED_HEADERS = ("cookie", "origin", "referer", "user-agent", "accept-language", "x-forwarded-for",
                     "x-real-ip", "x-forwarded-proto", "x-forwarded-host", "x-correlation-id", "x-admin-csrf")

#: Marks a gateway call, so telemetry and rate limits can tell it from browser traffic.
GATEWAY_HEADER = "x-codeleaf-gateway"


@dataclass
class V1Reply:
    """One answer from the v1 API."""

    status: int
    body: Any
    headers: httpx.Headers
    set_cookies: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return 200 <= self.status < 300

    @property
    def error(self) -> dict[str, Any]:
        """The v1 error envelope's inner object (empty when there is none)."""
        if isinstance(self.body, dict) and isinstance(self.body.get("error"), dict):
            return self.body["error"]
        return {}


class V1Gateway:
    """Calls ``/api/v1`` routes of the running app on behalf of a classic request."""

    def __init__(self, request: Request) -> None:
        self._request = request

    def _headers(self, extra: Mapping[str, str] | None) -> dict[str, str]:
        incoming = self._request.headers
        headers = {name: incoming[name] for name in FORWARDED_HEADERS if name in incoming}
        headers[GATEWAY_HEADER] = "1"
        headers.update(extra or {})
        return headers

    def _client(self) -> httpx.AsyncClient:
        client = self._request.client
        transport = httpx.ASGITransport(app=self._request.app, client=(client.host, client.port) if client else
                                        ("127.0.0.1", 0))
        return httpx.AsyncClient(transport=transport, base_url=str(self._request.base_url).rstrip("/"),
                                 timeout=None)

    async def call(self, method: str, path: str, *, json_body: Any = None, params: Mapping[str, Any] | None = None,
                   content: bytes | None = None, files: Any = None, data: Any = None,
                   headers: Mapping[str, str] | None = None) -> V1Reply:
        """One v1 call. ``path`` is relative to ``/api/v1`` (e.g. ``/exams/123``)."""
        kwargs: dict[str, Any] = {"params": _clean(params), "headers": self._headers(headers)}
        if json_body is not None:
            kwargs["json"] = json_body
        if content is not None:
            kwargs["content"] = content
        if files is not None:
            kwargs["files"] = files
        if data is not None:
            kwargs["data"] = data
        async with self._client() as client:
            response = await client.request(method, f"/api/v1{path}", **kwargs)
            return _reply(response)

    async def stream(self, method: str, path: str, *, json_body: Any = None,
                     params: Mapping[str, Any] | None = None,
                     headers: Mapping[str, str] | None = None) -> tuple[int, httpx.Headers, AsyncIterator[bytes]]:
        """A streamed v1 call: (status, headers, body chunks). The caller must consume the chunks."""
        client = self._client()
        request = client.build_request(method, f"/api/v1{path}", json=json_body, params=_clean(params),
                                       headers=self._headers(headers))
        response = await client.send(request, stream=True)

        async def chunks() -> AsyncIterator[bytes]:
            try:
                async for chunk in response.aiter_raw():
                    yield chunk
            finally:
                await response.aclose()
                await client.aclose()

        return response.status_code, response.headers, chunks()


def _clean(params: Mapping[str, Any] | None) -> dict[str, Any] | None:
    if not params:
        return None
    return {key: value for key, value in params.items() if value is not None and value != ""}


def _reply(response: httpx.Response) -> V1Reply:
    body: Any = None
    if response.content:
        try:
            body = response.json()
        except (json.JSONDecodeError, UnicodeDecodeError):
            body = response.content
    return V1Reply(response.status_code, body, response.headers, response.headers.get_list("set-cookie"))


# Responses ------------------------------------------------------------------------------
class ClassicJSONResponse(JSONResponse):
    """JSON as the classic (Flask) API wrote it: keys sorted, so objects the UI iterates keep their order."""

    def render(self, content: Any) -> bytes:
        return json.dumps(content, sort_keys=True, ensure_ascii=False, allow_nan=False,
                          separators=(",", ":")).encode("utf-8")


def classic_json(body: Any, status: int = 200, *, reply: V1Reply | None = None) -> JSONResponse:
    """A classic JSON answer; cookies the v1 call set (sign-in, sign-out) are passed on."""
    response = ClassicJSONResponse(body, status_code=status)
    if reply is not None:
        relay_cookies(reply, response)
    return response


def relay_cookies(reply: V1Reply, response: Response) -> Response:
    for cookie in reply.set_cookies:
        response.headers.append("set-cookie", cookie)
    return response


def classic_error(reply: V1Reply, *, message: str | None = None, **extra: Any) -> JSONResponse:
    """A v1 error in the classic flat shape: ``{"error": message, "code": code, **details}``."""
    error = reply.error
    details = error.get("details") if isinstance(error.get("details"), dict) else {}
    body = {**details, "error": message or error.get("message") or "Request failed",
            "code": error.get("code") or "ERROR", **extra}
    response = ClassicJSONResponse(body, status_code=reply.status)
    retry_after = reply.headers.get("retry-after")
    if retry_after:
        response.headers["Retry-After"] = retry_after
    return relay_cookies(reply, response)


def translate(reply: V1Reply, shape: Callable[[Any], Any], status: int | None = None) -> JSONResponse:
    """The classic answer for a v1 reply: ``shape(body)`` on success, the classic error otherwise."""
    if not reply.ok:
        return classic_error(reply)
    return classic_json(shape(reply.body), status or reply.status, reply=reply)


def passthrough_stream(status: int, headers: httpx.Headers, chunks: AsyncIterator[bytes]) -> StreamingResponse:
    media_type = headers.get("content-type", "application/x-ndjson")
    return StreamingResponse(chunks, status_code=status, media_type=media_type)
