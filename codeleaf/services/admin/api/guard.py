"""Authentication and authorization for every console endpoint.

``Depends(guard.viewer)`` admits any signed-in administrator;
``Depends(guard.operator)`` additionally needs a role that may change state;
``Depends(guard.super_admin)`` one that may act on the whole platform.
Every non-GET request must carry ``X-CSRF-Token`` matching the session.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from fastapi import Request, Response

from codeleaf.services.admin.api.wire import correlation_id
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.auth import AdminAuthService
from codeleaf.services.admin.domain.errors import AdminForbidden
from codeleaf.services.admin.domain.model import AdminActor, AdminSession, Outcome
from codeleaf.services.admin.domain.roles import Permission

_SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
CSRF_HEADER = "X-CSRF-Token"


@dataclass(frozen=True)
class AdminCookie:
    """The console's own cookie, scoped to the admin API only."""

    secure: bool
    max_age: int
    name: str = "codeleaf_admin"
    path: str = "/api/v1/admin"

    def set(self, response: Response, token: str) -> None:
        response.set_cookie(self.name, token, max_age=self.max_age, path=self.path, secure=self.secure,
                            httponly=True, samesite="strict")

    def clear(self, response: Response) -> None:
        response.delete_cookie(self.name, path=self.path, secure=self.secure, httponly=True, samesite="strict")


@dataclass(frozen=True)
class AuthenticatedAdmin:
    actor: AdminActor
    session: AdminSession
    token: str

    @property
    def expires_at(self) -> datetime:
        return self.session.expires_at


class AdminGuard:
    def __init__(self, auth: AdminAuthService, cookie: AdminCookie, auditor: Auditor) -> None:
        self._auth = auth
        self._cookie = cookie
        self._auditor = auditor

    @property
    def cookie(self) -> AdminCookie:
        return self._cookie

    def authenticated(self, request: Request) -> AuthenticatedAdmin:
        token = request.cookies.get(self._cookie.name, "")
        session = self._auth.authenticate(token)
        if request.method not in _SAFE_METHODS:
            self._auth.verify_csrf(session, request.headers.get(CSRF_HEADER))
        # The role always comes from the server-side session record.
        actor = AdminActor(email=session.email, role=session.role, correlation_id=correlation_id(request))
        return AuthenticatedAdmin(actor=actor, session=session, token=token)

    def viewer(self, request: Request) -> AdminActor:
        return self._authorize(request, Permission.VIEW)

    def operator(self, request: Request) -> AdminActor:
        return self._authorize(request, Permission.OPERATE)

    def super_admin(self, request: Request) -> AdminActor:
        return self._authorize(request, Permission.ADMINISTER)

    def _authorize(self, request: Request, permission: Permission) -> AdminActor:
        actor = self.authenticated(request).actor
        if not actor.can(permission):
            self._auditor.record(actor, "access.denied", f"{request.method} {request.url.path}",
                                 outcome=Outcome.DENIED)
            raise AdminForbidden()
        return actor
