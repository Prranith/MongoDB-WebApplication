"""Who is calling: the principal model and FastAPI dependencies.

The platform resolves the caller lazily from the session cookie through a
:class:`PrincipalResolver`, which the identity service provides. Endpoints
declare what they need (``Depends(require_user)``) instead of checking paths
in a global gate, so each service owns its own authorization rules.

Caller identity (who is calling, from which address, with which session) is
worked out in one place over the raw ASGI scope (:func:`client_ip_of`,
:func:`known_subject_of`, :func:`session_token_of`), so the FastAPI
dependencies, request telemetry and idempotency scoping always agree.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

from fastapi import Request
from starlette.datastructures import Headers
from starlette.requests import cookie_parser

from codeleaf.common.config import DEFAULT_SESSION_COOKIE
from codeleaf.common.errors import Unauthorized


@dataclass(frozen=True)
class Principal:
    user_id: str
    name: str
    email: str

    @property
    def subject(self) -> str:
        """Stable key for per-caller limits and ownership: ``user:<id>``."""
        return f"user:{self.user_id}"


@runtime_checkable
class PrincipalResolver(Protocol):
    def resolve(self, session_token: str) -> Principal | None:
        """The signed-in user for a session token, or None if invalid/expired."""


_UNRESOLVED = object()


def current_principal(request: Request) -> Principal | None:
    """The signed-in user or None. Resolved at most once per request."""
    cached = getattr(request.state, "principal", _UNRESOLVED)
    if cached is not _UNRESOLVED:
        return cached
    principal: Principal | None = None
    resolver: PrincipalResolver | None = getattr(request.app.state, "principal_resolver", None)
    cookie_name: str = getattr(request.app.state, "session_cookie_name", DEFAULT_SESSION_COOKIE)
    token = request.cookies.get(cookie_name)
    if resolver is not None and token:
        principal = resolver.resolve(token)
    request.state.principal = principal
    return principal


def require_user(request: Request) -> Principal:
    principal = current_principal(request)
    if principal is None:
        raise Unauthorized("Sign in to continue")
    return principal


def caller_subject(request: Request) -> str:
    """``user:<id>`` when signed in, else ``ip:<address>`` from the socket.

    Forwarded headers are only trusted when the platform marks the request as
    coming through a trusted proxy (see CorrelationMiddleware).
    """
    principal = current_principal(request)
    if principal is not None:
        return principal.subject
    return f"ip:{client_ip(request)}"


def client_ip(request: Request) -> str:
    return client_ip_of(request.scope)


# Scope-level caller identity ------------------------------------------------
def client_ip_of(scope: Mapping[str, Any]) -> str:
    """The trusted forwarded address if the platform set one, else the socket peer."""
    trusted = (scope.get("state") or {}).get("client_ip")
    if trusted:
        return trusted
    client = scope.get("client")
    return client[0] if client else "unknown"


def known_subject_of(scope: Mapping[str, Any]) -> str:
    """``user:<id>`` if a principal was already resolved for this request, else ``ip:<address>``.

    Never resolves the session itself, so callers outside the endpoint (such
    as telemetry) add no database work.
    """
    principal = (scope.get("state") or {}).get("principal")
    if principal is not None:
        return principal.subject
    return f"ip:{client_ip_of(scope)}"


def session_token_of(scope: Mapping[str, Any], cookie_name: str = DEFAULT_SESSION_COOKIE) -> str | None:
    """The session cookie's value, parsed exactly as ``request.cookies`` would; None when absent or empty."""
    header = Headers(raw=list(scope.get("headers") or [])).get("cookie")
    return (cookie_parser(header).get(cookie_name) or None) if header else None
