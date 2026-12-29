"""Editing accounts in the console (needs the identity service). Every write needs an operator.

POST   /api/v1/admin/users                       create an account and e-mail an invitation
POST   /api/v1/admin/users/bulk                  {"action": "suspend"|"activate"|"sign_out", "userIds": [1-100]}
PATCH  /api/v1/admin/users/{id}                  {"name"?, "college"?, "emailVerified"?}
POST   /api/v1/admin/users/{id}/password-reset   e-mail a reset link (it is never shown here)
GET    /api/v1/admin/users/{id}/sessions         open sessions: device, last seen, IP
DELETE /api/v1/admin/users/{id}/sessions/{sid}   end one of them
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Response

from codeleaf.common.errors import ValidationFailed
from codeleaf.services.admin.api.control_schemas import AccountPatchIn, BulkUsersIn, NewAccountIn
from codeleaf.services.admin.api.guard import AdminGuard
from codeleaf.services.admin.api.schemas import UserOut
from codeleaf.services.admin.api.wire import to_wire
from codeleaf.services.admin.application.accounts import AccountEditing
from codeleaf.services.admin.domain.model import AdminActor


def build_accounts_router(accounts: AccountEditing, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin/users", tags=["admin"])
    Operator = Annotated[AdminActor, Depends(guard.operator)]

    @router.post("", status_code=201)
    def create_user(body: NewAccountIn, actor: Operator) -> dict[str, Any]:
        user, invited = accounts.create(actor, name=body.name, email=body.email, college=body.college,
                                        invite=body.invite)
        return {"user": UserOut.of(user).dump(), "invited": invited}

    @router.post("/bulk")
    def change_many(body: BulkUsersIn, actor: Operator) -> dict[str, Any]:
        return accounts.bulk(actor, body.action, body.user_ids)

    @router.patch("/{user_id}")
    def update_user(user_id: str, body: AccountPatchIn, actor: Operator) -> dict[str, Any]:
        changes = body.changes()
        if not changes:
            raise ValidationFailed("Provide name, college or emailVerified")
        user = accounts.update(actor, user_id, changes)
        return {**UserOut.of(user).dump(), "emailVerified": user.email_verified}

    @router.post("/{user_id}/password-reset")
    def send_password_reset(user_id: str, actor: Operator) -> dict[str, Any]:
        return {"sentTo": accounts.send_password_reset(actor, user_id)}

    @router.get("/{user_id}/sessions", dependencies=[Depends(guard.viewer)])
    def list_sessions(user_id: str) -> dict[str, Any]:
        return {"items": to_wire(accounts.sessions(user_id))}

    @router.delete("/{user_id}/sessions/{session_id}", status_code=204)
    def revoke_session(user_id: str, session_id: str, actor: Operator) -> Response:
        accounts.revoke_session(actor, user_id, session_id[:64])
        return Response(status_code=204)

    return router
