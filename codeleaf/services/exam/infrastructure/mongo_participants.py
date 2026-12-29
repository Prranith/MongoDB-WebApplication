"""``participants``: one document per student per exam (``_id = "<room>:<sid>"``).

One focused adapter per port role, all over the same collection and codec:

* :class:`MongoParticipantLookup`    -> ``ParticipantLookup``
* :class:`MongoParticipantStore`     -> ``ParticipantStore``
* :class:`MongoStandingWriter`       -> ``StandingWriter``
* :class:`MongoRoomRoster`           -> ``RoomRoster``
* :class:`MongoParticipantAccounts`  -> ``ParticipantAccounts``

:func:`prepare_participants` creates the collection's indexes once.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any

from pymongo import ASCENDING, DESCENDING, UpdateMany
from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError

from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.exam.domain.participant import Participant, Removal, Standing
from codeleaf.services.exam.infrastructure import codec

_STATE_FILTERS: dict[str, dict[str, Any]] = {
    "": {},
    "active": {"removed": None, "finished": False},
    "finished": {"removed": None, "finished": True},
    "removed": {"removed": {"$ne": None}},
}


def prepare_participants(collection: Collection) -> Collection:
    """Create the ``participants`` indexes (idempotent) and return the collection."""
    ensure_ttl_index(collection)
    ensure_index(collection, [("room", ASCENDING), ("score", DESCENDING), ("lastSubmissionAt", ASCENDING)],
                 name="room_score")
    ensure_index(collection, [("room", ASCENDING), ("rollNo", ASCENDING)], name="room_roll", unique=True)
    ensure_index(collection, [("room", ASCENDING), ("accountId", ASCENDING)], name="room_account", unique=True)
    ensure_index(collection, [("room", ASCENDING), ("joinedAt", ASCENDING), ("sid", ASCENDING)],
                 name="room_joined")
    ensure_index(collection, [("accountId", ASCENDING)], name="account")
    return collection


class ParticipantCollection:
    """Base of the ``participants`` adapters: the shared handle and decoding helpers."""

    def __init__(self, collection: Collection) -> None:
        self._members = collection

    @staticmethod
    def _key(room_id: str, student_id: str) -> dict[str, Any]:
        return {"_id": codec.participant_id(room_id, student_id)}

    @staticmethod
    def _one(doc: dict[str, Any] | None) -> Participant | None:
        return codec.participant_from_doc(doc) if doc else None

    @staticmethod
    def _many(docs: Iterable[dict[str, Any]]) -> list[Participant]:
        return [codec.participant_from_doc(doc) for doc in docs]


class MongoParticipantLookup(ParticipantCollection):
    """``ParticipantLookup``."""

    def get(self, room_id: str, student_id: str) -> Participant | None:
        return self._one(self._members.find_one(self._key(room_id, student_id)))

    def by_account(self, room_id: str, account_id: str) -> Participant | None:
        if not account_id:
            return None
        return self._one(self._members.find_one({"room": room_id, "accountId": account_id}))

    def matching(self, room_id: str, *, roll_no: str, account_id: str) -> list[Participant]:
        return self._many(self._members.find({"room": room_id,
                                              "$or": [{"rollNo": roll_no}, {"accountId": account_id}]}))


class MongoParticipantStore(ParticipantCollection):
    """``ParticipantStore``: the unique (room, rollNo) and (room, accountId) indexes refuse duplicates."""

    def insert(self, participant: Participant, *, expire_at: datetime) -> bool:
        try:
            self._members.insert_one({**codec.participant_to_doc(participant), "expireAt": expire_at})
            return True
        except DuplicateKeyError:
            return False

    def update_profile(self, room_id: str, student_id: str, *, name: str, branch: str, section: str) -> None:
        self._members.update_one(self._key(room_id, student_id),
                                 {"$set": {"name": name, "branch": branch, "section": section}})

    def mark_finished(self, room_id: str, student_id: str, at: datetime) -> bool:
        result = self._members.update_one({**self._key(room_id, student_id), "finished": False},
                                          {"$set": {"finished": True, "finishedAt": at}})
        return result.modified_count == 1

    def remove(self, room_id: str, student_id: str, removal: Removal, *, finish: bool) -> bool:
        fields: dict[str, Any] = {"removed": codec.removal_to_doc(removal)}
        if finish:
            fields.update({"finished": True, "finishedAt": removal.at})
        return self._members.update_one(self._key(room_id, student_id), {"$set": fields}).matched_count == 1

    def reinstate(self, room_id: str, student_id: str, standing: Standing) -> bool:
        result = self._members.update_one(
            self._key(room_id, student_id),
            {"$set": {"removed": None, "finished": False, "finishedAt": None, **codec.standing_fields(standing)}})
        return result.matched_count == 1


class MongoStandingWriter(ParticipantCollection):
    """``StandingWriter``: the score fields grading recomputes."""

    def set_standings(self, room_id: str, standings: Mapping[str, Standing]) -> None:
        # ``UpdateMany``: the in-memory database of development cannot run pymongo's ``UpdateOne`` in bulk.
        self._members.bulk_write([UpdateMany(self._key(room_id, student_id), {"$set": codec.standing_fields(standing)})
                                  for student_id, standing in standings.items()], ordered=False)


class MongoRoomRoster(ParticipantCollection):
    """``RoomRoster``: per-room lists ordered by arrival (``room_joined`` index)."""

    def count(self, room_id: str) -> int:
        return self._members.count_documents({"room": room_id})

    def recent(self, room_id: str, limit: int) -> list[Participant]:
        rows = self._members.find({"room": room_id}).sort([("joinedAt", DESCENDING), ("sid", DESCENDING)]).limit(limit)
        return list(reversed(self._many(rows)))

    def page(self, room_id: str, *, limit: int, after: tuple[datetime, str] | None = None,
             state: str = "") -> list[Participant]:
        query: dict[str, Any] = {"room": room_id, **_STATE_FILTERS.get(state, {})}
        if after is not None:
            joined, sid = after
            query["$or"] = [{"joinedAt": {"$gt": joined}}, {"joinedAt": joined, "sid": {"$gt": sid}}]
        return self._many(self._members.find(query).sort([("joinedAt", ASCENDING), ("sid", ASCENDING)]).limit(limit))

    def all(self, room_id: str) -> list[Participant]:
        return self._many(self._members.find({"room": room_id}))


class MongoParticipantAccounts(ParticipantCollection):
    """``ParticipantAccounts``: cross-room queries on the ``account`` index."""

    def of_account(self, account_id: str, *, limit: int = 200) -> list[Participant]:
        return self._many(self._members.find({"accountId": account_id}).sort("joinedAt", DESCENDING).limit(limit))

    def count_all(self) -> int:
        return self._members.count_documents({})

    def unlink_account(self, account_id: str) -> int:
        count = 0
        for doc in self._members.find({"accountId": account_id}, {"_id": 1, "sid": 1}):
            # Keeps the unique (room, accountId) index satisfied for several unlinked records.
            self._members.update_one({"_id": doc["_id"]}, {"$set": {"accountId": f"deleted:{doc['sid']}"}})
            count += 1
        return count
