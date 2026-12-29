"""JSON-over-HTTP helpers shared by the provider adapters.

Translates every transport outcome into a provider signal that names the
provider and a status or short reason only: response bodies (which may echo
the request) and keys never leave this module.
"""

from __future__ import annotations

import json
import time
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import httpx

from codeleaf.services.assistant.domain.errors import ProviderHttpError, ProviderUnavailable

MAX_RETRY_AFTER = 600.0


def post_json(client: httpx.Client, provider: str, url: str, payload: dict[str, Any], *,
              headers: dict[str, str], timeout: float) -> dict[str, Any]:
    with _signals(provider):
        response = client.post(url, json=payload, headers=headers, timeout=timeout)
        _check_status(provider, response)
        return _object(provider, response)


def stream_json(client: httpx.Client, provider: str, url: str, payload: dict[str, Any], *,
                headers: dict[str, str], timeout: float) -> Iterator[dict[str, Any]]:
    """The JSON events of a server-sent-event answer, as they arrive.

    A server that answers with plain JSON instead yields that one object.
    Ends early (after at least one event) when ``timeout`` seconds have passed
    in total, or when the connection breaks part-way: the caller sees that the
    answer has no end and treats it as cut off.
    """
    deadline = time.monotonic() + timeout
    received = False
    with _signals(provider), client.stream("POST", url, json=payload, headers=headers, timeout=timeout) as response:
        _check_status(provider, response)
        if "text/event-stream" not in response.headers.get("content-type", ""):
            response.read()
            yield _object(provider, response)
            return
        lines = response.iter_lines()
        while True:
            try:
                line = next(lines, None)
            except httpx.HTTPError:
                if not received:
                    raise
                return
            if line is None or line.strip() == "data: [DONE]":
                return
            if line.startswith("data:"):
                try:
                    event = json.loads(line[5:])
                except ValueError as exc:
                    raise ProviderUnavailable(provider, "unreadable response") from exc
                if isinstance(event, dict):
                    received = True
                    yield event
            if time.monotonic() > deadline:
                if not received:
                    raise ProviderUnavailable(provider, "timed out")
                return


@contextmanager
def _signals(provider: str) -> Iterator[None]:
    try:
        yield
    except httpx.TimeoutException as exc:
        raise ProviderUnavailable(provider, "timed out") from exc
    except httpx.HTTPError as exc:
        raise ProviderUnavailable(provider, "network error") from exc


def _check_status(provider: str, response: httpx.Response) -> None:
    if response.status_code >= 400:
        raise ProviderHttpError(provider, response.status_code, retry_after=_retry_after(response))


def _retry_after(response: httpx.Response) -> float | None:
    try:
        seconds = float(response.headers.get("retry-after", ""))
    except ValueError:
        return None
    return min(seconds, MAX_RETRY_AFTER) if seconds > 0 else None


def _object(provider: str, response: httpx.Response) -> dict[str, Any]:
    try:
        body = response.json()
    except ValueError as exc:
        raise ProviderUnavailable(provider, "unreadable response") from exc
    if not isinstance(body, dict):
        raise ProviderUnavailable(provider, "unreadable response")
    return body
