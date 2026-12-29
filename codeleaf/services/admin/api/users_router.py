"""User accounts in the console (needs the identity service).

GET    /api/v1/admin/users                    list (q, status, cursor, limit; verified, college, createdAfter,
                                              createdBefore, online; sort: newest|oldest|name|email): avatar,
                                              provider, verified, sessions, online, last seen, requests/failures
                                              over 7 days
GET    /api/v1/admin/users/{id}               account, sessions, exams, meetings, jobs, activity
POST   /api/v1/admin/users/{id}/sessions/revoke   sign the user out everywhere
PUT    /api/v1/admin/users/{id}/status        {"status": "active"|"suspended"}
DELETE /api/v1/admin/users/{id}               delete the account
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from codeleaf.common.pagination import clamp_limit
from codeleaf.contracts.identity import UserFilter
from codeleaf.services.admin.api.guard import AdminGuard
from codeleaf.services.admin.api.schemas import (
    RevokedOut,
    StatusIn,
    UserDetailOut,
    UserOut,
    UserPageOut,
    UserRowOut,
)
from codeleaf.services.admin.api.wire import parse_optional_moment
from codeleaf.services.admin.application.users import UserAdministration
from codeleaf.services.admin.domain.model import AdminActor


def user_filter(verified: bool | None = None, college: str = "", online: bool = False,
                created_after: str = Query("", alias="createdAfter"),
                created_before: str = Query("", alias="createdBefore")) -> UserFilter:
    return UserFilter(verified=verified, college=college[:180], online=online,
                      created_after=parse_optional_moment("createdAfter", created_after),
                      created_before=parse_optional_moment("createdBefore", created_before))


def build_users_router(users: UserAdministration, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin/users", tags=["admin"])
    Operator = Annotated[AdminActor, Depends(guard.operator)]

    @router.get("", response_model=UserPageOut, dependencies=[Depends(guard.viewer)])
    def list_users(filters: Annotated[UserFilter, Depends(user_filter)], q: str = "", status: str = "",
                   cursor: str | None = None, limit: int | None = None, sort: str = "newest") -> UserPageOut:
        page = users.list(query=q, status=status, cursor=cursor, limit=clamp_limit(limit, default=50, maximum=500),
                          filters=filters, sort=sort)
        return UserPageOut(items=[UserRowOut.of_row(row) for row in page.items], next_cursor=page.next_cursor,
                           total=page.total, matched=page.matched)

    @router.get("/{user_id}", response_model=UserDetailOut, dependencies=[Depends(guard.viewer)])
    def user_detail(user_id: str) -> UserDetailOut:
        return UserDetailOut.of(users.dossier(user_id))

    @router.post("/{user_id}/sessions/revoke", response_model=RevokedOut)
    def revoke_sessions(user_id: str, actor: Operator) -> RevokedOut:
        return RevokedOut(revoked=users.revoke_sessions(actor, user_id))

    @router.put("/{user_id}/status", response_model=UserOut)
    def set_status(user_id: str, body: StatusIn, actor: Operator) -> UserOut:
        return UserOut.of(users.set_status(actor, user_id, body.status))

    @router.delete("/{user_id}", status_code=204)
    def delete_user(user_id: str, actor: Operator) -> Response:
        users.delete(actor, user_id)
        return Response(status_code=204)

    return router
