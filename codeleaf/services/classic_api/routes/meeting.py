"""Classic meeting routes (PeerJS mesh room lifecycle) on top of the v1 meeting service.

| classic route                       | v1 route(s)                                                   |
|-------------------------------------|---------------------------------------------------------------|
| GET/POST /api/meeting/new-id        | POST /meetings/reservations (NDJSON progress when asked)      |
| POST /api/meeting/create            | POST /meetings                                                |
| POST /api/meeting/join              | POST /meetings/{id}/participants (+ GET /meetings/{id})       |
| POST /api/meeting/leave             | GET /meetings/{id} + DELETE /meetings/{id}/participants/{p}   |
| POST /api/meeting/remove            | DELETE .../participants/{target}?actorPeerId= + GET status    |
| POST /api/meeting/end               | GET /meetings/{id} + POST /meetings/{id}/end                  |
| POST /api/meeting/event             | POST /meetings/{id}/events                                    |
| GET  /api/meeting/status/{room_id}  | GET /meetings/{id}?peerId=                                    |
| GET  /api/meeting/peers             | GET /meetings/{id}/peers?peerId=                              |
| POST /api/meeting/media             | POST /meetings/{id}/media-session                             |
| POST /api/meeting/cleanup           | none: v1 purges empty rooms itself; answers ``purged: 0``     |

Classic meeting errors are ``{"status": "error", "error": message}``; a missing
sign-in is ``{"error": "Sign in to continue", "code": "AUTH_REQUIRED"}`` (401).
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from codeleaf.common.errors import AppError
from codeleaf.common.security import current_principal
from codeleaf.contracts import room_ids
from codeleaf.services.classic_api.gateway import V1Gateway, V1Reply, classic_json, refused_result

NDJSON = "application/x-ndjson"

#: v1 conflicts/validation the classic API answered with 400.
_BAD_REQUEST_CODES = {"DISPLAY_NAME_TAKEN", "CANNOT_REMOVE_HOST", "UNSUPPORTED_EVENT", "VALIDATION_FAILED",
                      "VALIDATION_ERROR", "INVALID_INPUT", "MEETING_ENDED"}


# Shaping -------------------------------------------------------------------------------
def _ok(body: dict[str, Any], status: int = 200, reply: V1Reply | None = None) -> JSONResponse:
    return classic_json({"status": "ok", **body}, status, reply=reply)


def _fail(message: str, status: int) -> JSONResponse:
    return classic_json({"status": "error", "error": message}, status)


#: Failures the browser must tell apart by code; the others keep the classic body without one.
TOLD_APART = frozenset({"REMOVED_FROM_MEETING", "MEETING_NOT_FOUND", "MEETING_ENDED", "DISPLAY_NAME_TAKEN",
                        "ACCOUNT_ALREADY_JOINED", "CREATOR_ALREADY_PRESENT", "PARTICIPANT_NOT_FOUND"})


def meeting_error(reply: V1Reply, room_id: str, messages: dict[str, str] | None = None) -> JSONResponse:
    """A v1 failure in the classic meeting shape (messages the old UI matches on are kept)."""
    if reply.status == 401:
        return classic_json({"error": "Sign in to continue", "code": "AUTH_REQUIRED"}, 401)
    code = str(reply.error.get("code") or "")
    message = (messages or {}).get(code) or {
        "MEETING_NOT_FOUND": f"\"Meeting room '{room_id}' not found\"",  # str(KeyError) kept its quotes
        "NOT_A_PARTICIPANT": "Participant is not in this meeting",
        "PARTICIPANT_NOT_FOUND": "Participant not found",
        "UNSUPPORTED_EVENT": "Unsupported meeting event",
    }.get(code) or reply.error.get("message") or "Request failed"
    status = reply.status
    if status == 422 or code in _BAD_REQUEST_CODES:
        status = 400
    response = classic_json({"status": "error", "error": message, **({"code": code} if code in TOLD_APART else {})}, status)
    if reply.headers.get("retry-after"):
        response.headers["Retry-After"] = reply.headers["retry-after"]
    return response


def status_shape(body: dict[str, Any]) -> dict[str, Any]:
    return {"roomId": body.get("roomId"), "roomTitle": body.get("title") or "CodeLeaf Meeting",
            "participantCount": body.get("participantCount", 0), "isOpen": body.get("isOpen", True) is not False,
            "createdAt": body.get("createdAt", ""), "activeAt": body.get("activeAt", ""),
            "hostPeerId": body.get("hostPeerId", ""), "isHost": bool(body.get("isHost")),
            "endedAt": body.get("endedAt") or "", "endedBy": "",
            "mediaMode": body.get("mediaMode") or "mesh",
            # Listed by v1 only for callers who are in the meeting: whom to connect to, and as whom to show them.
            "participants": [{"peerId": p["peerId"], "name": p["name"]} for p in body.get("participants", [])]}


def event_body(peer_id: str, event_type: str, payload: dict[str, Any]) -> dict[str, Any]:
    """The classic UI's event payloads in the v1 event schema."""
    if event_type == "chat":
        shaped: dict[str, Any] = {"text": payload.get("message") or payload.get("text") or ""}
        if payload.get("targetPeerId"):
            shaped["targetPeerId"] = payload["targetPeerId"]
    elif event_type == "reaction":
        shaped = {"emoji": payload.get("emoji") or ""}
    elif event_type == "participant":
        shaped = {"action": payload.get("action") or payload.get("type") or "activity"}
        if payload.get("detail"):
            shaped["detail"] = str(payload["detail"])
    else:
        shaped = dict(payload)
    return {"peerId": peer_id, "type": event_type, "payload": shaped}


def leave_shape(room_id: str, peer_id: str, before: dict[str, Any]) -> dict[str, Any]:
    """The old leave summary, derived from the roster seen just before leaving."""
    members = [p["peerId"] for p in before.get("participants", [])]
    if peer_id not in members:
        return {"roomId": room_id, "remainingParticipants": before.get("participantCount", 0),
                "destroyed": False, "removed": False}
    remaining = [p for p in members if p != peer_id]
    if not remaining:
        return {"roomId": room_id, "remainingParticipants": 0, "destroyed": True, "removed": True}
    host = before.get("hostPeerId", "")
    host_changed = host == peer_id
    return {"roomId": room_id, "remainingParticipants": len(remaining), "destroyed": False, "removed": True,
            "hostPeerId": remaining[0] if host_changed else host, "hostChanged": host_changed}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def _body(request: Request) -> dict[str, Any]:
    """Like Flask's ``get_json(force=True, silent=True) or {}`` (sendBeacon posts a Blob)."""
    try:
        data = json.loads(await request.body() or b"{}")
    except (ValueError, UnicodeDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _text(body: dict[str, Any], key: str) -> str:
    value = body.get(key)
    return str(value).strip() if value is not None else ""


def _path(room_id: str) -> str:
    return f"/meetings/{quote(room_id, safe='')}"


async def _status(gateway: V1Gateway, room_id: str, peer_id: str = "") -> V1Reply:
    return await gateway.call("GET", _path(room_id), params={"peerId": peer_id or None})


# new-id ----------------------------------------------------------------------------------
def _progress(percent: float, label: str, detail: str, started: datetime) -> str:
    elapsed = int((datetime.now(timezone.utc) - started).total_seconds() * 1000)
    return json.dumps({"type": "progress", "percent": percent, "label": label, "detail": detail,
                       "stage": "reserve" if percent > 2 else "queued", "scope": "", "elapsedMs": elapsed},
                      separators=(",", ":")) + "\n"


async def _reserve(gateway: V1Gateway) -> tuple[int, dict[str, Any]]:
    try:
        reply = await gateway.call("POST", "/meetings/reservations")
    except AppError as refusal:   # paused by an administrator; the answer may already have begun
        return refused_result(refusal)
    if reply.status == 401:
        return 401, {"error": "Sign in to continue", "code": "AUTH_REQUIRED"}
    if not reply.ok:
        return 503, {"status": "error", "error": reply.error.get("message") or "Could not reserve a room ID"}
    body = reply.body
    return 200, {"status": "ok", "roomId": body["roomId"], "display": body["display"], "token": body["token"]}


def build_router() -> APIRouter:
    router = APIRouter(prefix="/api/meeting", tags=["classic"])

    @router.api_route("/new-id", methods=["GET", "POST"])
    async def new_id(request: Request) -> Response:
        gateway = V1Gateway(request)
        if NDJSON not in (request.headers.get("accept") or ""):
            status, body = await _reserve(gateway)
            return classic_json(body, status)

        async def lines() -> AsyncIterator[str]:
            started = datetime.now(timezone.utc)
            yield _progress(2, "Request received by the CodeLeaf server", "", started)
            yield _progress(5, "Creating room…", "Looking for a free room ID", started)
            status, body = await _reserve(gateway)
            if status == 200:
                yield _progress(95, "Room ID reserved", body["display"], started)
            yield json.dumps({"type": "result", "httpStatus": status, "data": body}, separators=(",", ":")) + "\n"

        return StreamingResponse(lines(), media_type=NDJSON,
                                 headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})

    @router.post("/create")
    async def create(request: Request) -> JSONResponse:
        body = await _body(request)
        room_id = room_ids.normalize(_text(body, "roomId")) or room_ids.normalize(_text(body, "preferredRoomId"))
        reply = await V1Gateway(request).call("POST", "/meetings", json_body={
            "title": _text(body, "roomTitle"), "roomId": room_id or None,
            "reservationToken": _text(body, "preferredRoomIdToken") or None})
        if not reply.ok:
            if reply.status == 401:
                return meeting_error(reply, room_id)
            message = reply.error.get("message") or "Could not create the meeting"
            return _fail(message, 409 if reply.status == 409 and "exist" in message else 503)
        principal = current_principal(request)
        host = (principal.name or principal.email) if principal else ""
        created = reply.body
        return _ok({"roomId": created["roomId"], "roomTitle": created.get("title") or "CodeLeaf Meeting",
                    "hostName": str(host or "Account").strip(), "createdAt": created.get("createdAt", "")})

    @router.post("/join")
    async def join(request: Request) -> JSONResponse:
        body = await _body(request)
        room_id = room_ids.normalize(_text(body, "roomId"))
        peer_id = _text(body, "peerId")
        if not room_id:
            return _fail("roomId is required", 400)
        if not peer_id:
            return _fail("peerId is required", 400)
        # Like the classic handler: a blank name joins as "Anonymous" (never the account name).
        name = " ".join(_text(body, "participantName").split()) or "Anonymous"
        gateway = V1Gateway(request)
        reply = await gateway.call("POST", f"{_path(room_id)}/participants",
                                   json_body={"peerId": peer_id, "displayName": name})
        if not reply.ok:
            return meeting_error(reply, room_id)
        joined = reply.body
        return _ok({"roomId": joined["roomId"], "participantName": name,
                    "participantCount": joined["participantCount"],
                    "roomTitle": joined.get("title") or "CodeLeaf Meeting",
                    "hostPeerId": joined.get("hostPeerId", ""), "isHost": bool(joined.get("isHost")),
                    "isOpen": True, "mediaMode": joined.get("mediaMode") or "mesh"})

    @router.post("/media")
    async def media(request: Request) -> JSONResponse:
        body = await _body(request)
        room_id = room_ids.normalize(_text(body, "roomId"))
        peer_id = _text(body, "peerId")
        if not room_id or not peer_id:
            return _fail("roomId and peerId are required", 400)
        reply = await V1Gateway(request).call("POST", f"{_path(room_id)}/media-session", json_body={"peerId": peer_id})
        if not reply.ok:
            return meeting_error(reply, room_id)
        return _ok({"url": reply.body["url"], "token": reply.body["token"]})

    @router.post("/leave")
    async def leave(request: Request) -> JSONResponse:
        body = await _body(request)
        room_id = room_ids.normalize(_text(body, "roomId"))
        peer_id = _text(body, "peerId")
        if not room_id:
            return _fail("roomId is required", 400)
        gateway = V1Gateway(request)
        before = await _status(gateway, room_id, peer_id)
        if before.status == 404:
            return _ok({"roomId": room_id, "destroyed": False, "reason": "not_found"})
        if not before.ok:
            return meeting_error(before, room_id)
        summary = leave_shape(room_id, peer_id, before.body)
        if summary["removed"]:
            reply = await gateway.call("DELETE", f"{_path(room_id)}/participants/{quote(peer_id, safe='')}")
            if not reply.ok:
                return meeting_error(reply, room_id)
        return _ok(summary)

    @router.post("/remove")
    async def remove(request: Request) -> JSONResponse:
        body = await _body(request)
        room_id = room_ids.normalize(_text(body, "roomId"))
        peer_id, target = _text(body, "peerId"), _text(body, "targetPeerId")
        if not room_id or not peer_id or not target:
            return _fail("roomId, peerId, and targetPeerId are required", 400)
        if target == peer_id:  # v1 would treat this as leaving; the classic route refused it
            return _fail("The host cannot remove themselves", 400)
        gateway = V1Gateway(request)
        reply = await gateway.call("DELETE", f"{_path(room_id)}/participants/{quote(target, safe='')}",
                                   params={"actorPeerId": peer_id})
        if not reply.ok:
            if reply.error.get("code") == "CANNOT_REMOVE_HOST":
                return _fail("The host cannot remove themselves", 400)
            return meeting_error(reply, room_id, {"NOT_HOST": "Only the meeting host can remove participants"})
        after = await _status(gateway, room_id, peer_id)
        state = after.body if after.ok else {}
        return _ok({"roomId": room_id, "removedPeerId": target,
                    "remainingParticipants": state.get("participantCount", 0),
                    "hostPeerId": state.get("hostPeerId", "")})

    @router.post("/end")
    async def end(request: Request) -> JSONResponse:
        body = await _body(request)
        room_id = room_ids.normalize(_text(body, "roomId"))
        peer_id = _text(body, "peerId")
        if not room_id or not peer_id:
            return _fail("roomId and peerId are required", 400)
        gateway = V1Gateway(request)
        before = await _status(gateway, room_id, peer_id)
        reply = await gateway.call("POST", f"{_path(room_id)}/end", json_body={"peerId": peer_id})
        if not reply.ok:
            return meeting_error(reply, room_id, {"NOT_HOST": "Only the meeting host can end the meeting",
                                                       "NOT_A_PARTICIPANT": "Only the meeting host can end the meeting"})
        members = before.body.get("participants", []) if before.ok else []
        ended_by = next((p["name"] for p in members if p.get("isHost")), "") or "the host"
        return _ok({"roomId": room_id, "isOpen": False, "endedAt": _now(), "endedBy": ended_by})

    @router.post("/event")
    async def event(request: Request) -> JSONResponse:
        body = await _body(request)
        room_id = room_ids.normalize(_text(body, "roomId"))
        peer_id = _text(body, "peerId")
        event_type = _text(body, "eventType").lower()
        payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
        if not room_id or not peer_id or not event_type:
            return _fail("roomId, peerId, and eventType are required", 400)
        if event_type not in {"chat", "reaction", "participant"}:
            return _fail("Unsupported meeting event", 400)
        reply = await V1Gateway(request).call("POST", f"{_path(room_id)}/events",
                                              json_body=event_body(peer_id, event_type, payload))
        if not reply.ok:
            return meeting_error(reply, room_id)
        return _ok({"roomId": room_id, "eventType": event_type})

    @router.get("/status/{room_id}")
    async def status(room_id: str, request: Request) -> JSONResponse:
        room_id = room_ids.normalize(room_id)
        reply = await _status(V1Gateway(request), room_id, (request.query_params.get("peerId") or "").strip())
        if not reply.ok:
            return meeting_error(reply, room_id)
        return _ok(status_shape(reply.body))

    @router.get("/peers")
    async def peers(request: Request) -> JSONResponse:
        room_id = room_ids.normalize(request.query_params.get("roomId"))
        peer_id = (request.query_params.get("peerId") or "").strip()
        if not room_id:
            return _fail("roomId is required", 400)
        gateway = V1Gateway(request)
        if peer_id:
            reply = await gateway.call("GET", f"{_path(room_id)}/peers", params={"peerId": peer_id})
            if not reply.ok:
                return meeting_error(reply, room_id, {"MEETING_NOT_FOUND": "Room not found"})
            ids = list(reply.body.get("peerIds", []))
        else:  # no caller peer: the members-only roster is not available, report the count only
            reply = await _status(gateway, room_id)
            if not reply.ok:
                return meeting_error(reply, room_id, {"MEETING_NOT_FOUND": "Room not found"})
            ids = []
        return _ok({"roomId": room_id, "peerIds": ids, "count": len(ids)})

    @router.post("/cleanup")
    async def cleanup(request: Request) -> JSONResponse:
        if current_principal(request) is None:
            return classic_json({"error": "Sign in to continue", "code": "AUTH_REQUIRED"}, 401)
        return _ok({"purged": 0})

    return router
