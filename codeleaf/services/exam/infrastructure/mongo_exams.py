"""``exams``: one document per exam room (settings, paper, lifecycle, seats, timer).

One focused adapter per port role, all over the same collection and codec:

* :class:`MongoExamReader`       -> ``ExamReader``
* :class:`MongoExamTransitions`  -> ``ExamTransitions``
* :class:`MongoExamEditor`       -> ``ExamEditor``
* :class:`MongoDatasetLinks`     -> ``DatasetLinks``
* :class:`MongoTimerBookings`    -> ``TimerBookings``
* :class:`MongoSettlementBookings` -> ``SettlementBookings``
* :class:`MongoSeatLedger`       -> ``SeatLedger``
* :class:`MongoExamCatalog`      -> ``ExamCatalog`` (in :mod:`mongo_exam_catalog`)

:func:`prepare_exams` creates the collection's indexes once; the adapters only
share the handle (through :class:`ExamCollection`).

Status guards are not decided here: every status-dependent write receives its
allowed statuses from the application, which reads them off the lifecycle
state table (``domain.lifecycle.Lifecycle``).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pymongo import DESCENDING
from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError

from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.exam.domain.datasets import DatasetMeta
from codeleaf.services.exam.domain.exam import Exam, TimerBooking
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.domain.paper import Paper
from codeleaf.services.exam.domain.schedule import Schedule
from codeleaf.services.exam.domain.settings import ExamSettings
from codeleaf.services.exam.infrastructure import codec


def prepare_exams(collection: Collection) -> Collection:
    """Create the ``exams`` indexes (idempotent) and return the collection."""
    ensure_ttl_index(collection)
    ensure_index(collection, [("mentorId", 1), ("createdAt", DESCENDING)], name="mentor_created")
    ensure_index(collection, [("status", 1), ("createdAt", DESCENDING)], name="status_created")
    return collection


def in_statuses(statuses: tuple[ExamStatus, ...]) -> dict[str, Any]:
    return {"$in": [s.value for s in statuses]}


class ExamCollection:
    """Base of the ``exams`` adapters: the shared handle and the conditional-update helpers."""

    def __init__(self, collection: Collection) -> None:
        self._exams = collection

    def _matched(self, query: dict[str, Any], update: dict[str, Any]) -> bool:
        """True when the condition matched (the write applied, even if nothing changed)."""
        return self._exams.update_one(query, update).matched_count == 1

    def _modified(self, query: dict[str, Any], update: dict[str, Any]) -> bool:
        """True only when this call changed the document (exactly-one-winner updates)."""
        return self._exams.update_one(query, update).modified_count == 1


class MongoExamReader(ExamCollection):
    """``ExamReader``."""

    def get(self, room_id: str) -> Exam | None:
        doc = self._exams.find_one({"_id": room_id})
        return codec.exam_from_doc(doc) if doc else None

    def exists(self, room_id: str) -> bool:
        return self._exams.count_documents({"_id": room_id}, limit=1) > 0


class MongoExamTransitions(ExamCollection):
    """``ExamTransitions``: conditional updates, so exactly one caller wins each transition."""

    def start(self, room_id: str, *, started_at: datetime, auto: bool, clear_schedule: bool,
              from_statuses: tuple[ExamStatus, ...]) -> bool:
        query: dict[str, Any] = {"_id": room_id, "status": in_statuses(from_statuses)}
        if auto:
            query.update({"schedule.confirmed": True, "schedule.startAt": started_at})
        fields: dict[str, Any] = {"status": ExamStatus.LIVE.value, "startedAt": started_at, "autoStarted": auto}
        if clear_schedule:
            fields["schedule"] = None
        return self._modified(query, {"$set": fields})

    def end(self, room_id: str, *, ended_at: datetime, reason: str, settle_at: datetime,
            from_statuses: tuple[ExamStatus, ...]) -> bool:
        return self._modified(
            {"_id": room_id, "status": in_statuses(from_statuses)},
            {"$set": {"status": ExamStatus.ENDED.value, "endedAt": ended_at, "endReason": reason, "locked": True,
                      "settleAt": settle_at}})

    def set_locked(self, room_id: str, locked: bool, *, allowed_statuses: tuple[ExamStatus, ...]) -> bool:
        return self._matched({"_id": room_id, "status": in_statuses(allowed_statuses)}, {"$set": {"locked": locked}})


class MongoExamEditor(ExamCollection):
    """``ExamEditor``: inserting the exam and saving the mentor's edits."""

    def insert(self, exam: Exam, *, expire_at: datetime) -> bool:
        try:
            self._exams.insert_one({**codec.exam_to_doc(exam), "expireAt": expire_at})
            return True
        except DuplicateKeyError:
            return False

    def save_title(self, room_id: str, title: str) -> bool:
        return self._matched({"_id": room_id}, {"$set": {"title": title}})

    def save_settings(self, room_id: str, settings: ExamSettings, *,
                      allowed_statuses: tuple[ExamStatus, ...]) -> bool:
        return self._matched({"_id": room_id, "status": in_statuses(allowed_statuses)},
                             {"$set": {"settings": codec.settings_to_doc(settings)}})

    def save_schedule(self, room_id: str, schedule: Schedule | None, *,
                      allowed_statuses: tuple[ExamStatus, ...]) -> bool:
        return self._matched({"_id": room_id, "status": in_statuses(allowed_statuses)},
                             {"$set": {"schedule": codec.schedule_to_doc(schedule)}})

    def save_paper(self, room_id: str, paper: Paper, *, unconfirm_schedule: bool,
                   allowed_statuses: tuple[ExamStatus, ...]) -> bool:
        saved = self._matched({"_id": room_id, "status": in_statuses(allowed_statuses)},
                              {"$set": codec.paper_fields(paper)})
        if saved and unconfirm_schedule:
            self._exams.update_one({"_id": room_id, "schedule": {"$ne": None}},
                                   {"$set": {"schedule.confirmed": False}})
        return saved


class MongoDatasetLinks(ExamCollection):
    """``DatasetLinks``: the capped, name-unique ``datasets`` array of the exam document."""

    def add_dataset(self, room_id: str, meta: DatasetMeta, *, max_count: int) -> bool:
        return self._modified(
            {"_id": room_id, f"datasets.{max_count - 1}": {"$exists": False},
             "datasets.collection": {"$ne": meta.collection}},
            {"$push": {"datasets": codec.dataset_meta_to_doc(meta)}})

    def remove_dataset(self, room_id: str, dataset_id: str) -> bool:
        return self._modified({"_id": room_id}, {"$pull": {"datasets": {"id": dataset_id}}})


class MongoTimerBookings(ExamCollection):
    """``TimerBookings``."""

    def set_timer(self, room_id: str, booking: TimerBooking | None) -> None:
        self._exams.update_one({"_id": room_id}, {"$set": {"timer": codec.timer_to_doc(booking)}})


class MongoSettlementBookings(ExamCollection):
    """``SettlementBookings``: only the caller that saw the current booking moves it."""

    def rebook(self, room_id: str, booked: datetime, at: datetime | None) -> bool:
        return self._modified({"_id": room_id, "settleAt": booked}, {"$set": {"settleAt": at}})


class MongoSeatLedger(ExamCollection):
    """``SeatLedger``: ``memberCount`` moves atomically and never passes the capacity or zero."""

    def claim_seat(self, room_id: str, capacity: int) -> bool:
        return self._modified({"_id": room_id, "memberCount": {"$lt": int(capacity)}}, {"$inc": {"memberCount": 1}})

    def release_seat(self, room_id: str) -> None:
        self._exams.update_one({"_id": room_id, "memberCount": {"$gt": 0}}, {"$inc": {"memberCount": -1}})
