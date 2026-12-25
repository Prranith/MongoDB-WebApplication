"""Identity HTTP API.

Auth (``/api/v1/auth``)
  GET    /session              who is signed in (public)
  POST   /signup               start sign-up, emails a code              201
  POST   /signup/verify        confirm the code, creates account+session 201
  POST   /signup/resend        email a new code                          204
  POST   /sessions             sign in                                    201
  DELETE /sessions/current     sign out                                   204
  POST   /password/forgot      email a reset link                         204
  POST   /password/reset       set a new password with the link token     204
  PUT    /password             change password (signed in)                204

Users (``/api/v1/users``, signed in)
  GET/PATCH/DELETE /me, GET / (search), GET /{userId}

Colleges: GET /api/v1/colleges (public)
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response

from codeleaf.common.http.schema import PageOut
from codeleaf.common.ratelimit import RateLimitGate, RateRule
from codeleaf.common.security import Principal, client_ip, current_principal, require_user
from codeleaf.services.identity.api.cookies import SessionCookie, client_of
from codeleaf.services.identity.api.schemas import (
    ChangePasswordIn,
    CollegesOut,
    EmailIn,
    LoginIn,
    ProfilePatchIn,
    PublicProfileOut,
    PublicUserOut,
    ResetIn,
    SessionOut,
    SignupIn,
    SignupStartedOut,
    UserOut,
    VerifyIn,
)
from codeleaf.services.identity.application.colleges import CollegeDirectory
from codeleaf.services.identity.application.deletion import AccountDeletion
from codeleaf.services.identity.application.login import LoginService
from codeleaf.services.identity.application.passwords import PasswordService
from codeleaf.services.identity.application.profiles import ProfileService
from codeleaf.services.identity.application.signup import SignupRequest, SignupService
from codeleaf.services.identity.domain.policies import normalize_email

CurrentUser = Annotated[Principal, Depends(require_user)]

LOGIN_RULE = "auth.login"
SIGNUP_RULE = "auth.signup"
VERIFY_RULE = "auth.verify"
RESET_RULE = "auth.password_reset"
CHANGE_RULE = "auth.password_change"

# Sign-in, sign-up, verify and reset match the classic app: 8 attempts a minute per IP and email.
RATE_RULES: dict[str, RateRule] = {
    LOGIN_RULE: RateRule(burst=8, every=7.5, description="Sign-in attempts per IP and email"),
    SIGNUP_RULE: RateRule(burst=8, every=7.5, description="Sign-up and code resend per IP and email"),
    VERIFY_RULE: RateRule(burst=8, every=7.5, description="Verification code attempts per IP and email"),
    RESET_RULE: RateRule(burst=8, every=7.5, description="Password reset requests per IP and email"),
    CHANGE_RULE: RateRule(burst=5, every=30, description="Password changes per user"),
}


@dataclass(frozen=True)
class IdentityUseCases:
    signup: SignupService
    login: LoginService
    passwords: PasswordService
    profiles: ProfileService
    deletion: AccountDeletion
    colleges: CollegeDirectory


def build_router(uc: IdentityUseCases, limiter: RateLimitGate, cookie: SessionCookie) -> APIRouter:
    router = APIRouter()
    router.include_router(_auth_router(uc, limiter, cookie))
    router.include_router(_users_router(uc, cookie))

    @router.get("/api/v1/colleges", response_model=CollegesOut, tags=["identity"])
    def colleges() -> CollegesOut:
        return CollegesOut(items=list(uc.colleges.names()))

    return router


def _throttle(limiter: RateLimitGate, rule: str, request: Request, email: str = "") -> None:
    limiter.check(rule, f"ip:{client_ip(request)}|{normalize_email(email)[:254]}")


def _auth_router(uc: IdentityUseCases, limiter: RateLimitGate, cookie: SessionCookie) -> APIRouter:
    router = APIRouter(prefix="/api/v1/auth", tags=["auth"])
    _add_session_routes(router, uc, limiter, cookie)
    _add_signup_routes(router, uc, limiter, cookie)
    _add_password_routes(router, uc, limiter, cookie)
    return router


def _add_session_routes(router: APIRouter, uc: IdentityUseCases, limiter: RateLimitGate, cookie: SessionCookie) -> None:
    """Who is signed in, sign in, sign out."""

    @router.get("/session", response_model=SessionOut)
    def session(request: Request, response: Response) -> SessionOut:
        response.headers["Cache-Control"] = "no-store"
        principal = current_principal(request)
        if principal is None:
            return SessionOut(authenticated=False)
        return SessionOut(authenticated=True, user=UserOut.of(uc.profiles.me(principal.user_id)))

    @router.post("/sessions", response_model=SessionOut, status_code=201)
    def login(body: LoginIn, request: Request, response: Response) -> SessionOut:
        _throttle(limiter, LOGIN_RULE, request, body.email)
        user, token = uc.login.login(body.email, body.password, client_of(request))
        cookie.set(response, token)
        response.headers["Cache-Control"] = "no-store"
        return SessionOut(authenticated=True, user=UserOut.of(user))

    @router.delete("/sessions/current", status_code=204)
    def logout(request: Request) -> Response:
        uc.login.logout(cookie.read(request), client_of(request))
        response = Response(status_code=204)
        cookie.clear(response)
        return response


def _add_signup_routes(router: APIRouter, uc: IdentityUseCases, limiter: RateLimitGate, cookie: SessionCookie) -> None:
    """Start sign-up, verify the emailed code, resend it."""

    @router.post("/signup", response_model=SignupStartedOut, status_code=201)
    def signup(body: SignupIn, request: Request) -> SignupStartedOut:
        _throttle(limiter, SIGNUP_RULE, request, body.email)
        email = uc.signup.start(SignupRequest(name=body.name, email=body.email, password=body.password,
                                              college=body.college))
        return SignupStartedOut(email=email)

    @router.post("/signup/verify", response_model=SessionOut, status_code=201)
    def verify(body: VerifyIn, request: Request, response: Response) -> SessionOut:
        _throttle(limiter, VERIFY_RULE, request, body.email)
        user, token = uc.signup.verify(body.email, body.code, client_of(request))
        cookie.set(response, token)
        return SessionOut(authenticated=True, user=UserOut.of(user))

    @router.post("/signup/resend", status_code=204)
    def resend(body: EmailIn, request: Request) -> Response:
        _throttle(limiter, SIGNUP_RULE, request, body.email)
        uc.signup.resend(body.email)
        return Response(status_code=204)


def _add_password_routes(router: APIRouter, uc: IdentityUseCases, limiter: RateLimitGate,
                         cookie: SessionCookie) -> None:
    """Forgotten password, reset with the emailed token, change while signed in."""

    @router.post("/password/forgot", status_code=204)
    def forgot_password(body: EmailIn, request: Request) -> Response:
        _throttle(limiter, RESET_RULE, request, body.email)
        uc.passwords.request_reset(body.email)
        return Response(status_code=204)

    @router.post("/password/reset", status_code=204)
    def reset_password(body: ResetIn, request: Request) -> Response:
        _throttle(limiter, RESET_RULE, request)
        uc.passwords.reset(body.token, body.new_password, client_of(request))
        response = Response(status_code=204)
        cookie.clear(response)
        return response

    @router.put("/password", status_code=204)
    def change_password(body: ChangePasswordIn, request: Request,
                        principal: CurrentUser) -> Response:
        limiter.check(CHANGE_RULE, principal.subject)
        uc.passwords.change(principal.user_id, body.current_password, body.new_password,
                            current_session_token=cookie.read(request), client=client_of(request))
        return Response(status_code=204)


def _users_router(uc: IdentityUseCases, cookie: SessionCookie) -> APIRouter:
    router = APIRouter(prefix="/api/v1/users", tags=["users"])

    @router.get("/me", response_model=UserOut)
    def me(principal: CurrentUser) -> UserOut:
        return UserOut.of(uc.profiles.me(principal.user_id))

    @router.patch("/me", response_model=UserOut)
    def update_me(body: ProfilePatchIn, principal: CurrentUser) -> UserOut:
        return UserOut.of(uc.profiles.update(principal.user_id, body.changes()))

    @router.delete("/me", status_code=204)
    def delete_me(request: Request, principal: CurrentUser) -> Response:
        uc.deletion.delete(principal.user_id, client_of(request))
        response = Response(status_code=204)
        cookie.clear(response)
        return response

    @router.get("", response_model=PageOut[PublicUserOut])
    def search(_: CurrentUser, q: Annotated[str, Query(max_length=200)] = "",
               limit: Annotated[int | None, Query(ge=1)] = None,
               cursor: Annotated[str | None, Query(max_length=500)] = None) -> PageOut[PublicUserOut]:
        page = uc.profiles.search(q, cursor=cursor, limit=limit)
        return PageOut[PublicUserOut](items=[PublicUserOut.of(u) for u in page.items], next_cursor=page.next_cursor)

    @router.get("/{user_id}", response_model=PublicProfileOut)
    def profile(user_id: str, principal: CurrentUser) -> PublicProfileOut:
        found = uc.profiles.public_profile(principal.user_id, user_id)
        return PublicProfileOut.of_profile(found.user, is_self=found.is_self)

    return router
