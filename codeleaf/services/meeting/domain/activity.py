"""Meeting activity: chat messages, reactions and participant events.

Each event type is an :class:`EventPolicy` (Strategy) that whitelists and
validates its payload and decides who may read it. Adding a type means
registering a policy in :func:`default_event_policies`.

The server owns ``id``, ``peerId``, ``senderName`` and ``createdAt``;
policies build a fresh payload from known keys only, so a client cannot
spoof them.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Protocol

from codeleaf.services.meeting.domain.errors import (
    EventPayloadTooLarge,
    InvalidMeetingInput,
    UnsupportedEvent,
)
from codeleaf.services.meeting.domain.model import peer_id as parse_peer_id

MAX_PAYLOAD_BYTES = 4096
CHAT_TEXT_MAX = 2000
_EVENT_ID = re.compile(r"^\d{13}-[0-9a-f]{8}$")


@dataclass(frozen=True)
class MeetingEvent:
    id: str
    kind: str
    peer_id: str
    sender_name: str
    created_at: datetime
    payload: dict[str, Any] = field(default_factory=dict)


class EventPolicy(Protocol):
    kind: str

    def normalize(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        """The stored payload, built only from allowed keys. Raises on invalid input."""

    def visible_to(self, event: MeetingEvent, viewer_peer: str) -> bool: ...


def _text(payload: Mapping[str, Any], key: str, *, required: bool, maximum: int) -> str:
    value = payload.get(key)
    if value is None and not required:
        return ""
    if not isinstance(value, str) or (required and not value.strip()):
        raise InvalidMeetingInput(f"payload.{key} must be a non-empty string" if required
                                  else f"payload.{key} must be a string")
    value = value.strip()
    if len(value) > maximum:
        raise InvalidMeetingInput(f"payload.{key} must be at most {maximum} characters")
    return value


class _Public:
    def visible_to(self, event: MeetingEvent, viewer_peer: str) -> bool:
        return True


class ChatPolicy:
    """``{text, targetPeerId?}``. A targeted (private) message is only readable
    by its sender and its target."""

    kind = "chat"

    def normalize(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        result: dict[str, Any] = {"text": _text(payload, "text", required=True, maximum=CHAT_TEXT_MAX)}
        target = payload.get("targetPeerId")
        if target:
            result["targetPeerId"] = parse_peer_id(str(target))
        return result

    def visible_to(self, event: MeetingEvent, viewer_peer: str) -> bool:
        target = event.payload.get("targetPeerId")
        return not target or viewer_peer in (target, event.peer_id)


class ReactionPolicy(_Public):
    """``{emoji}``."""

    kind = "reaction"

    def normalize(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        return {"emoji": _text(payload, "emoji", required=True, maximum=16)}


class ParticipantActivityPolicy(_Public):
    """``{action, detail?}`` such as hand raised, muted, screen shared."""

    kind = "participant"

    def normalize(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        result = {"action": _text(payload, "action", required=True, maximum=40)}
        detail = _text(payload, "detail", required=False, maximum=200)
        if detail:
            result["detail"] = detail
        return result


class EventPolicies:
    """Registry of event types."""

    def __init__(self, policies: Iterable[EventPolicy] = ()) -> None:
        self._policies: dict[str, EventPolicy] = {}
        for policy in policies:
            self.register(policy)

    def register(self, policy: EventPolicy) -> None:
        self._policies[policy.kind] = policy

    def get(self, kind: str) -> EventPolicy:
        policy = self._policies.get(kind)
        if policy is None:
            raise UnsupportedEvent(kind)
        return policy

    def kinds(self) -> tuple[str, ...]:
        return tuple(self._policies)

    def visible_to(self, event: MeetingEvent, viewer_peer: str) -> bool:
        policy = self._policies.get(event.kind)
        return policy is not None and policy.visible_to(event, viewer_peer)


def default_event_policies() -> EventPolicies:
    return EventPolicies([ChatPolicy(), ReactionPolicy(), ParticipantActivityPolicy()])


def ensure_payload_size(payload: Mapping[str, Any], limit: int = MAX_PAYLOAD_BYTES) -> None:
    try:
        size = len(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode())
    except (TypeError, ValueError) as exc:
        raise InvalidMeetingInput("payload must be a JSON object") from exc
    if size > limit:
        raise EventPayloadTooLarge(limit)


# Event ids sort by creation time: ``<epoch ms, 13 digits>-<8 hex>``.
def event_id(at: datetime, suffix: str) -> str:
    return f"{int(at.timestamp() * 1000):013d}-{suffix}"


def since_bound(raw: str | None) -> str:
    """Lower bound (exclusive) for event ids, from an event id or an ISO time."""
    if not raw:
        return ""
    if _EVENT_ID.match(raw):
        return raw
    try:
        moment = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError as exc:
        raise InvalidMeetingInput("since must be an event id or an ISO-8601 time") from exc
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    # '~' sorts after every hex digit, so events in the same millisecond are excluded.
    return f"{int(moment.timestamp() * 1000):013d}-~"
