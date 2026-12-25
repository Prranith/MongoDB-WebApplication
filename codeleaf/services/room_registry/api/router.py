"""Room-number HTTP API.

POST /api/v1/room-ids            reserve a number for a create form (signed in; NDJSON progress on request)
GET  /api/v1/room-ids/{roomId}   which kind of room owns a number (public; used by /j/<id> invite links)
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.streaming import respond
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import require_user
from codeleaf.services.room_registry.api.schemas import ReservationOut, ReserveIn, RoomLookupOut
from codeleaf.services.room_registry.application.service import RoomRegistryService

RESERVE_RULE = "room_ids.reserve"
LOOKUP_RULE = "room_ids.lookup"


def build_router(service: RoomRegistryService, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/room-ids", tags=["room-ids"])

    @router.post("", status_code=201, response_model=ReservationOut,
                 dependencies=[Depends(require_user), Depends(rate_limited(limiter, RESERVE_RULE))])
    async def reserve(body: ReserveIn, request: Request):
        return await respond(request, lambda: ReservationOut.of(service.reserve(body.kind)), status_code=201)

    @router.get("/{room_id}", response_model=RoomLookupOut,
                dependencies=[Depends(rate_limited(limiter, LOOKUP_RULE))])
    def lookup(room_id: str) -> RoomLookupOut:
        return RoomLookupOut.of(service.lookup(room_id))

    return router
