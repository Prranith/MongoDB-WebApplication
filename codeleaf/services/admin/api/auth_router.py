"""Administrator sign-in.

POST   /api/v1/admin/auth/sessions          sign in (sets the codeleaf_admin cookie)
GET    /api/v1/admin/auth/session           who is signed in (+ the CSRF token)
DELETE /api/v1/admin/auth/sessions/current  sign out
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import client_ip
from codeleaf.services.admin.api.guard import AdminGuard, AuthenticatedAdmin
from codeleaf.services.admin.api.schemas import AdminOut, LoginIn, SessionOut
from codeleaf.services.admin.api.wire import correlation_id
from codeleaf.services.admin.application.auth import AdminAuthService

LOGIN_RULE = "admin.login"


def build_auth_router(auth: AdminAuthService, guard: AdminGuard, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin/auth", tags=["admin"])
    Signed = Annotated[AuthenticatedAdmin, Depends(guard.authenticated)]

    @router.post("/sessions", response_model=SessionOut, status_code=201)
    def sign_in(body: LoginIn, request: Request, response: Response) -> SessionOut:
        email = body.email.strip().lower()
        limiter.check(LOGIN_RULE, f"ip:{client_ip(request)}|{email}")
        signed_in = auth.sign_in(email, body.password, correlation_id=correlation_id(request))
        guard.cookie.set(response, signed_in.token)
        response.headers["Cache-Control"] = "no-store"
        session = signed_in.session
        return SessionOut(admin=AdminOut(email=session.email, role=session.role.value),
                          csrf_token=signed_in.csrf_token, expires_at=session.expires_at)

    @router.get("/session", response_model=SessionOut)
    def current(response: Response, admin: Signed) -> SessionOut:
        response.headers["Cache-Control"] = "no-store"
        return SessionOut(admin=AdminOut(email=admin.actor.email, role=admin.actor.role.value),
                          csrf_token=auth.csrf_token_for(admin.token), expires_at=admin.expires_at)

    @router.delete("/sessions/current", status_code=204)
    def sign_out(admin: Signed) -> Response:
        auth.sign_out(admin.token, admin.actor)
        response = Response(status_code=204)
        guard.cookie.clear(response)
        return response

    return router
