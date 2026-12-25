"""JSON-over-HTTP helper shared by the provider adapters.

Translates every transport outcome into a provider signal that names the
provider and a status or short reason only: response bodies (which may echo
the request) and keys never leave this module.
"""

from __future__ import annotations

from typing import Any

import httpx

from codeleaf.services.assistant.domain.errors import ProviderHttpError, ProviderUnavailable


def post_json(client: httpx.Client, provider: str, url: str, payload: dict[str, Any], *,
              headers: dict[str, str], timeout: float) -> dict[str, Any]:
    try:
        response = client.post(url, json=payload, headers=headers, timeout=timeout)
    except httpx.TimeoutException as exc:
        raise ProviderUnavailable(provider, "timed out") from exc
    except httpx.HTTPError as exc:
        raise ProviderUnavailable(provider, "network error") from exc
    if response.status_code >= 400:
        raise ProviderHttpError(provider, response.status_code)
    try:
        body = response.json()
    except ValueError as exc:
        raise ProviderUnavailable(provider, "unreadable response") from exc
    if not isinstance(body, dict):
        raise ProviderUnavailable(provider, "unreadable response")
    return body
