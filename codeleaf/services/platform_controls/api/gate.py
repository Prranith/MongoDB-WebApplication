"""The request gate: applies the switches to raw requests before any route or body parsing.

Costs nothing while everything is on: the state comes from memory (refreshed
off the event loop every few seconds), the body is read only for a program run
while some language is off, and the session is resolved only for a join that
is about to be refused.
"""

from __future__ import annotations

import json
from collections.abc import Callable

from starlette.concurrency import run_in_threadpool
from starlette.types import Receive, Scope

from codeleaf.common.errors import AppError
from codeleaf.common.http.request_gate import buffered_body
from codeleaf.common.security import PrincipalResolver, session_token_of
from codeleaf.services.platform_controls.application.controls import ControlPanel
from codeleaf.services.platform_controls.application.enforcement import Enforcement, refused
from codeleaf.services.platform_controls.domain import catalogue
from codeleaf.services.platform_controls.domain.routes import rule_for

_PREFIX = "/api/v1/"


class PlatformGate:
    """Implements :class:`codeleaf.common.http.request_gate.RequestGate`."""

    def __init__(self, panel: ControlPanel, enforcement: Enforcement, resolver: Callable[[], PrincipalResolver | None],
                 session_cookie: str) -> None:
        self._panel = panel
        self._enforcement = enforcement
        self._resolver = resolver
        self._cookie = session_cookie

    async def refusal(self, scope: Scope, receive: Receive) -> tuple[AppError | None, Receive]:
        method, path = scope["method"], scope["path"]
        if not path.startswith(_PREFIX):
            return None, receive
        state = await run_in_threadpool(self._panel.state) if self._panel.is_stale() else self._panel.state()
        decision = self._enforcement.block(state, method, path)
        if decision is not None:
            block, seated, room = decision
            if seated and await run_in_threadpool(self._holds_seat, scope, seated, room):
                return None, receive
            return refused(block), receive
        if state.any_language_off() and self._is_run(method, path):
            body, receive = await buffered_body(receive)
            block = self._enforcement.language_block(state, _language(body))
            return (refused(block) if block else None), receive
        return None, receive

    @staticmethod
    def _is_run(method: str, path: str) -> bool:
        found = rule_for(method, path)
        return found is not None and found[0].feature == catalogue.CODE_RUNS

    def _holds_seat(self, scope: Scope, feature: str, room: str) -> bool:
        token, resolver = session_token_of(scope, self._cookie), self._resolver()
        principal = resolver.resolve(token) if token and resolver is not None else None
        return principal is not None and self._enforcement.has_seat(feature, room, principal.user_id)


def _language(body: bytes) -> object:
    """The ``language`` field of a run request; anything unreadable is left for the route to refuse."""
    try:
        parsed = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return None
    return parsed.get("language") if isinstance(parsed, dict) else None
