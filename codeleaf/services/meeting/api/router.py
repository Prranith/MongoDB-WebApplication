"""Meeting HTTP API. Every endpoint requires a signed-in user.

POST   /api/v1/meetings/reservations                     hold a number for the create screen
POST   /api/v1/meetings                                  create a meeting
GET    /api/v1/meetings/{roomId}?peerId=                 status (participants for members only)
POST   /api/v1/meetings/{roomId}/participants            join / presence heartbeat
DELETE /api/v1/meetings/{roomId}/participants/{peerId}   leave (self) or remove (host, ?actorPeerId=)
POST   /api/v1/meetings/{roomId}/end                     host ends the meeting for everyone
POST   /api/v1/meetings/{roomId}/events                  record chat / reaction / participant activity
GET    /api/v1/meetings/{roomId}/events?peerId=&since=   activity after ``since`` (event id or ISO time)
GET    /api/v1/meetings/{roomId}/peers?peerId=           peer ids to connect to
POST   /api/v1/meetings/{roomId}/media-session            access to the media server (large meetings)
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, Depends, Query, Response

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.schema import PageOut
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import Principal, require_user
from codeleaf.services.meeting.api.schemas import (
    CreateMeetingIn,
    EventIn,
    EventOut,
    JoinIn,
    JoinOut,
    MediaSessionOut,
    MeetingCreatedOut,
    PeerIn,
    PeersOut,
    ReservationOut,
    StatusOut,
)
from codeleaf.services.meeting.application.activity import ActivityService
from codeleaf.services.meeting.application.lifecycle import MeetingLifecycle
from codeleaf.services.meeting.application.media import MediaAccess
from codeleaf.services.meeting.application.roster import RosterService

EVENT_RULE = "meeting.event"
CREATE_RULE = "meeting.create"

_PEER_QUERY = {"min_length": 1, "max_length": 64}


@dataclass(frozen=True)
class MeetingUseCases:
    lifecycle: MeetingLifecycle
    roster: RosterService
    activity: ActivityService
    media: MediaAccess


def build_router(use_cases: MeetingUseCases, limiter: RateLimitGate) -> APIRouter:
    """Compose the meeting routes; each group depends only on its own use case."""
    router = APIRouter(prefix="/api/v1/meetings", tags=["meetings"])
    _add_lifecycle_routes(router, use_cases.lifecycle, Depends(rate_limited(limiter, CREATE_RULE)))
    _add_roster_routes(router, use_cases.roster)
    _add_media_routes(router, use_cases.media)
    _add_activity_routes(router, use_cases.activity, Depends(rate_limited(limiter, EVENT_RULE)))
    return router


def _add_lifecycle_routes(router: APIRouter, lifecycle: MeetingLifecycle, create_throttle: Any) -> None:
    """Reserve a number, create, end."""

    @router.post("/reservations", status_code=201, response_model=ReservationOut, dependencies=[create_throttle])
    def reserve(user: Principal = Depends(require_user)) -> ReservationOut:
        return ReservationOut.of(lifecycle.reserve())

    @router.post("", status_code=201, response_model=MeetingCreatedOut, dependencies=[create_throttle])
    def create(body: CreateMeetingIn, user: Principal = Depends(require_user)) -> MeetingCreatedOut:
        meeting = lifecycle.create(owner_account_id=user.user_id, title=body.title, room_id=body.room_id,
                                   reservation_token=body.reservation_token)
        return MeetingCreatedOut.of(meeting)

    @router.post("/{room_id}/end", status_code=204)
    def end(room_id: str, body: PeerIn, user: Principal = Depends(require_user)) -> Response:
        lifecycle.end(room_id, peer_id=body.peer_id, account_id=user.user_id)
        return Response(status_code=204)


def _add_roster_routes(router: APIRouter, roster: RosterService) -> None:
    """Status, join/heartbeat, leave/remove, peers."""

    @router.get("/{room_id}", response_model=StatusOut)
    def status(room_id: str, peer_id: str | None = Query(None, alias="peerId", max_length=64),
               user: Principal = Depends(require_user)) -> StatusOut:
        return StatusOut.of(roster.status(room_id, peer=peer_id, account_id=user.user_id))

    @router.post("/{room_id}/participants", response_model=JoinOut)
    def join(room_id: str, body: JoinIn, user: Principal = Depends(require_user)) -> JoinOut:
        view = roster.join(room_id, peer=body.peer_id, display_name=body.display_name, account_id=user.user_id,
                           account_name=user.name)
        return JoinOut.of(view)

    @router.delete("/{room_id}/participants/{peer_id}", status_code=204)
    def leave_or_remove(room_id: str, peer_id: str,
                        actor_peer_id: str | None = Query(None, alias="actorPeerId", max_length=64),
                        user: Principal = Depends(require_user)) -> Response:
        if actor_peer_id and actor_peer_id != peer_id:
            roster.remove(room_id, actor_peer=actor_peer_id, target_peer=peer_id, account_id=user.user_id)
        else:
            roster.leave(room_id, peer=peer_id, account_id=user.user_id)
        return Response(status_code=204)

    @router.get("/{room_id}/peers", response_model=PeersOut)
    def peers(room_id: str, peer_id: str = Query(alias="peerId", **_PEER_QUERY),
              user: Principal = Depends(require_user)) -> PeersOut:
        others = roster.peers(room_id, peer=peer_id, account_id=user.user_id)
        return PeersOut(peer_ids=others, count=len(others))


def _add_media_routes(router: APIRouter, media: MediaAccess) -> None:
    @router.post("/{room_id}/media-session", response_model=MediaSessionOut)
    def media_session(room_id: str, body: PeerIn, response: Response,
                      user: Principal = Depends(require_user)) -> MediaSessionOut:
        session = media.session(room_id, peer=body.peer_id, account_id=user.user_id)
        response.headers["Cache-Control"] = "no-store"
        return MediaSessionOut(url=session.url, token=session.token)


def _add_activity_routes(router: APIRouter, activity: ActivityService, event_throttle: Any) -> None:
    """Chat, reactions and participant activity."""

    @router.post("/{room_id}/events", status_code=201, response_model=EventOut, dependencies=[event_throttle])
    def post_event(room_id: str, body: EventIn, user: Principal = Depends(require_user)) -> EventOut:
        event = activity.post(room_id, peer=body.peer_id, account_id=user.user_id, kind=body.type,
                              payload=body.payload)
        return EventOut.of(event)

    @router.get("/{room_id}/events", response_model=PageOut[EventOut])
    def list_events(room_id: str, peer_id: str = Query(alias="peerId", **_PEER_QUERY),
                    since: str | None = Query(None, max_length=64),
                    type: str | None = Query(None, max_length=40),
                    limit: int | None = Query(None, ge=1, le=500),
                    user: Principal = Depends(require_user)) -> PageOut[EventOut]:
        page = activity.list(room_id, peer=peer_id, account_id=user.user_id, since=since, kind=type, limit=limit)
        return PageOut[EventOut](items=[EventOut.of(e) for e in page.items], next_cursor=page.next_since)
