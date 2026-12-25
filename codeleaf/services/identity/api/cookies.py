"""The session cookie: HttpOnly, SameSite=Lax, Path=/."""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import Request, Response

from codeleaf.common.security import client_ip
from codeleaf.services.identity.domain.model import ClientInfo


@dataclass(frozen=True)
class SessionCookie:
    name: str
    secure: bool
    max_age_seconds: int

    def read(self, request: Request) -> str | None:
        return request.cookies.get(self.name) or None

    def set(self, response: Response, token: str) -> None:
        response.set_cookie(self.name, token, max_age=self.max_age_seconds, path="/", secure=self.secure,
                            httponly=True, samesite="lax")

    def clear(self, response: Response) -> None:
        response.delete_cookie(self.name, path="/", secure=self.secure, httponly=True, samesite="lax")


def client_of(request: Request) -> ClientInfo:
    return ClientInfo(ip=client_ip(request), user_agent=request.headers.get("user-agent", ""))
