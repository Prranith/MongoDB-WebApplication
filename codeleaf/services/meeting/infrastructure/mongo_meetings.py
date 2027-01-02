"""Meetings in MongoDB (database ``codeleaf_meeting``, collection ``meetings``).

Document shape::

    {_id: roomId, title, ownerAccountId, hostPeerId, creatorPeerId, creatorActive,
     createdAt, activeAt, joinSeq, version, expireAt, endedAt (set when an operator closed it),
     mediaMode: "mesh" | "sfu",
     participants: {peerId: {name, accountId, nameKey, isCreator, joinedAt, joinOrder, lastSeen}},
     accountIds: [...], participantCount,          # denormalised for queries
     events: {chat: [...], reaction: [...], participant: [...]}}

Roster writes are conditional on ``version`` (optimistic concurrency) and use
``$set`` on roster fields only, so they never overwrite events appended
concurrently with ``$push``. There is deliberately no in-memory fallback:
a database error surfaces as a 500 instead of silently splitting state.

One focused adapter per port role, all over the same collection:

* :class:`MongoMeetingStore`        -> ``MeetingStore`` (and ``MeetingReader``)
* :class:`MongoMeetingActivityLog`  -> ``MeetingActivityLog``
* :class:`MongoMeetingCatalog`      -> ``MeetingCatalog`` (and ``AccountMeetings``)

:func:`prepare_meetings` creates the collection's indexes once.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pymongo import DESCENDING
from pymongo.collection import Collection
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from codeleaf.common.clock import Clock, SystemClock
from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.meeting.domain.activity import MeetingEvent
from codeleaf.services.meeting.domain.model import Meeting, Participant

_NO_EVENTS = {"events": 0}


def prepare_meetings(db: Database) -> Collection:
    """The ``meetings`` collection with its indexes (idempotent)."""
    meetings: Collection = db["meetings"]
    ensure_ttl_index(meetings)
    ensure_index(meetings, [("createdAt", DESCENDING)], name="created_at")
    ensure_index(meetings, [("accountIds", 1)], name="account_ids")
    ensure_index(meetings, [("ownerAccountId", 1)], name="owner_account")
    return meetings


class MeetingsCollection:
    """Base of the ``meetings`` adapters: the shared collection handle."""

    def __init__(self, collection: Collection) -> None:
        self._meetings = collection

    def _event_lists(self, room_id: str) -> dict[str, list[dict[str, Any]]]:
        document = self._meetings.find_one({"_id": room_id}, {"events": 1}) or {}
        return {kind: list(items or []) for kind, items in (document.get("events") or {}).items()}


class MongoMeetingStore(MeetingsCollection):
    """``MeetingStore``. ``get``/``exists`` ignore rooms past ``expireAt``: Mongo's TTL sweep
    runs only about once a minute, and an emptied room must vanish on time."""

    def __init__(self, collection: Collection, clock: Clock | None = None) -> None:
        super().__init__(collection)
        self._clock = clock or SystemClock()

    def insert(self, meeting: Meeting, *, expire_at: datetime) -> bool:
        document = {"_id": meeting.room_id, "createdAt": meeting.created_at,
                    "ownerAccountId": meeting.owner_account_id, "events": {}, "endedAt": meeting.ended_at,
                    **_roster_fields(meeting), "expireAt": expire_at}
        try:
            self._meetings.insert_one(document)
        except DuplicateKeyError:
            return False
        return True

    def get(self, room_id: str) -> Meeting | None:
        return _to_meeting(self._meetings.find_one(self._live(room_id), _NO_EVENTS))

    def exists(self, room_id: str) -> bool:
        return self._meetings.count_documents(self._live(room_id), limit=1) > 0

    def _live(self, room_id: str) -> dict[str, Any]:
        return {"_id": room_id, "expireAt": {"$gt": self._clock.now()}}

    def save(self, meeting: Meeting, *, expected_version: int, expire_at: datetime) -> bool:
        fields = {**_roster_fields(meeting), "ownerAccountId": meeting.owner_account_id, "expireAt": expire_at}
        result = self._meetings.update_one({"_id": meeting.room_id, "version": expected_version},
                                           {"$set": fields, "$addToSet": {"pastAccountIds": {
                                               "$each": meeting.account_ids}}})
        return result.matched_count == 1

    def delete(self, room_id: str, *, expected_version: int | None = None) -> bool:
        query: dict[str, Any] = {"_id": room_id}
        if expected_version is not None:
            query["version"] = expected_version
        return self._meetings.delete_one(query).deleted_count == 1

    def mark_ended(self, room_id: str, *, at: datetime) -> bool:
        live = self._live(room_id)
        self._meetings.update_one({**live, "endedAt": None}, {"$set": {"endedAt": at}, "$inc": {"version": 1}})
        return self.exists(room_id)


class MongoMeetingActivityLog(MeetingsCollection):
    """``MeetingActivityLog``: ``$push`` with ``$slice`` keeps a bounded list per kind."""

    def append_event(self, room_id: str, event: MeetingEvent, *, account_id: str, keep: int,
                     expire_at: datetime) -> bool:
        item = {"id": event.id, "peerId": event.peer_id, "senderName": event.sender_name,
                "createdAt": event.created_at, "payload": event.payload}
        result = self._meetings.update_one(
            {"_id": room_id, f"participants.{event.peer_id}.accountId": account_id},
            {"$push": {f"events.{event.kind}": {"$each": [item], "$slice": -keep}},
             "$set": {"activeAt": event.created_at, "expireAt": expire_at}})
        return result.matched_count == 1

    def events(self, room_id: str) -> list[MeetingEvent]:
        return [
            MeetingEvent(id=item["id"], kind=kind, peer_id=item.get("peerId", ""),
                         sender_name=item.get("senderName", ""), created_at=item["createdAt"],
                         payload=dict(item.get("payload") or {}))
            for kind, items in self._event_lists(room_id).items() for item in items
        ]

    def event_counts(self, room_id: str) -> dict[str, int]:
        return {kind: len(items) for kind, items in self._event_lists(room_id).items()}


class MongoMeetingCatalog(MeetingsCollection):
    """``MeetingCatalog``: operator queries (events are never loaded)."""

    def list_recent(self, *, before: datetime | None, limit: int, is_open: bool | None = None) -> list[Meeting]:
        query: dict[str, Any] = {"createdAt": {"$lt": before}} if before else {}
        if is_open is not None:
            query["endedAt"] = None if is_open else {"$ne": None}
        return _meetings(self._meetings.find(query, _NO_EVENTS).sort("createdAt", DESCENDING).limit(limit))

    def involving_account(self, account_id: str) -> list[Meeting]:
        if not account_id:
            return []
        return _meetings(self._meetings.find({"$or": [{"ownerAccountId": account_id}, {"accountIds": account_id}]},
                                             _NO_EVENTS).sort("createdAt", DESCENDING))

    def has_attended(self, room_id: str, account_id: str) -> bool:
        return self._meetings.count_documents(
            {"_id": room_id, "$or": [{"ownerAccountId": account_id}, {"accountIds": account_id},
                                     {"pastAccountIds": account_id}]}, limit=1) > 0

    def totals(self) -> dict[str, int]:
        rows = list(self._meetings.aggregate([
            {"$group": {"_id": None, "meetings": {"$sum": 1}, "participants": {"$sum": "$participantCount"},
                        "open": {"$sum": {"$cond": [_OPEN, 1, 0]}},
                        "openParticipants": {"$sum": {"$cond": [_OPEN, "$participantCount", 0]}}}}]))
        row = rows[0] if rows else {}
        return {"meetings": int(row.get("meetings", 0)), "participants": int(row.get("participants", 0)),
                "open": int(row.get("open", 0)), "openParticipants": int(row.get("openParticipants", 0) or 0)}


#: Aggregation test for "not closed by an operator" (``endedAt`` missing or null).
_OPEN = {"$eq": [{"$ifNull": ["$endedAt", None]}, None]}


def _meetings(documents) -> list[Meeting]:
    return [m for m in (_to_meeting(doc) for doc in documents) if m is not None]


def _roster_fields(meeting: Meeting) -> dict[str, Any]:
    return {
        "title": meeting.title,
        "hostPeerId": meeting.host_peer_id,
        "creatorPeerId": meeting.creator_peer_id,
        "creatorActive": meeting.creator_active,
        "activeAt": meeting.active_at,
        "joinSeq": meeting.join_seq,
        "version": meeting.version,
        "participants": {pid: _participant_doc(p) for pid, p in meeting.participants.items()},
        "accountIds": meeting.account_ids,
        "participantCount": meeting.participant_count,
        "barredPeers": sorted(meeting.barred_peers),
        "barredAccounts": sorted(meeting.barred_accounts),
        "mediaMode": str(meeting.media_mode),
    }


def _participant_doc(p: Participant) -> dict[str, Any]:
    return {"name": p.name, "accountId": p.account_id, "nameKey": p.name_key, "isCreator": p.is_creator,
            "joinedAt": p.joined_at, "joinOrder": p.join_order, "lastSeen": p.last_seen}


def _to_meeting(doc: dict[str, Any] | None) -> Meeting | None:
    if not doc:
        return None
    participants = {
        pid: Participant(peer_id=pid, name=p.get("name", ""), account_id=p.get("accountId", ""),
                         is_creator=bool(p.get("isCreator")), joined_at=p["joinedAt"],
                         join_order=int(p.get("joinOrder", 0)), last_seen=p.get("lastSeen") or p["joinedAt"])
        for pid, p in (doc.get("participants") or {}).items()
    }
    return Meeting(
        room_id=doc["_id"], title=doc.get("title", ""), owner_account_id=doc.get("ownerAccountId", ""),
        created_at=doc["createdAt"], active_at=doc.get("activeAt") or doc["createdAt"],
        host_peer_id=doc.get("hostPeerId", ""), creator_peer_id=doc.get("creatorPeerId", ""),
        creator_active=bool(doc.get("creatorActive")), participants=participants,
        join_seq=int(doc.get("joinSeq", 0)), version=int(doc.get("version", 0)),
        ended_at=doc.get("endedAt") or None,
        barred_peers=set(doc.get("barredPeers") or ()), barred_accounts=set(doc.get("barredAccounts") or ()),
        media_mode=doc.get("mediaMode") or "mesh",
    )
