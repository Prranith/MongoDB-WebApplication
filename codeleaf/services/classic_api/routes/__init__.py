"""One module per classic route group; each exposes ``build_router() -> APIRouter``.

Add a group by writing its module and naming it in :data:`GROUPS`; remove one
by deleting both. Groups never import each other.
"""

from __future__ import annotations

from importlib import import_module

from fastapi import APIRouter

#: Route-group modules under this package, mounted in this order.
GROUPS: tuple[str, ...] = ("playground", "auth_misc", "workspace", "exam_rooms", "exam_participants", "meeting",
                           "assistant", "admin", "admin_control", "platform")


def build_routers() -> list[APIRouter]:
    return [import_module(f"{__name__}.{group}").build_router() for group in GROUPS]
