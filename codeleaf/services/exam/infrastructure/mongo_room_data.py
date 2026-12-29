"""Per-room collections: submissions, reveal budgets, datasets, answer keys.

Every document carries ``room`` and ``expireAt`` so :class:`MongoRoomDataStore`
can extend or delete everything a room owns in one place.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime

from pymongo import ASCENDING, ReturnDocument
from pymongo.collection import Collection
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.exam.domain.datasets import AnswerKey, Dataset
from codeleaf.services.exam.domain.submission import GradedAttempt, SubmissionRecord, SubmittedAnswer
from codeleaf.services.exam.infrastructure import codec

EXAMS = "exams"
PARTICIPANTS = "participants"
SUBMISSIONS = "submissions"
REVEAL_BUDGETS = "reveal_budgets"
DATASETS = "datasets"
ANSWER_KEYS = "answer_keys"
CHILD_COLLECTIONS = (PARTICIPANTS, SUBMISSIONS, REVEAL_BUDGETS, DATASETS, ANSWER_KEYS)


def _room_indexed(collection: Collection) -> Collection:
    ensure_ttl_index(collection)
    ensure_index(collection, [("room", ASCENDING)], name="room")
    return collection


class MongoSubmissionRepository:
    """One document per room/student/question: the latest answer and graded result.
    A revealed hidden case is never part of it."""

    def __init__(self, collection: Collection) -> None:
        self._subs = _room_indexed(collection)
        ensure_index(collection, [("room", ASCENDING), ("sid", ASCENDING)], name="room_sid")

    @staticmethod
    def _id(room_id: str, student_id: str, question_id: str) -> str:
        return f"{room_id}:{student_id}:{question_id}"

    def get(self, room_id: str, student_id: str, question_id: str) -> SubmissionRecord | None:
        doc = self._subs.find_one({"_id": self._id(room_id, student_id, question_id)})
        return codec.submission_from_doc(doc) if doc else None

    def save_draft(self, room_id: str, student_id: str, question_id: str, question_type: str,
                   answer: SubmittedAnswer, *, at: datetime, expire_at: datetime) -> None:
        self._subs.update_one(
            {"_id": self._id(room_id, student_id, question_id)},
            {"$set": {"answer": codec.answer_to_doc(answer), "draftSavedAt": at, "questionType": question_type,
                      "expireAt": expire_at},
             "$setOnInsert": {"room": room_id, "sid": student_id, "questionId": question_id, "graded": None,
                              "submittedAt": None}},
            upsert=True)

    def record_grade(self, room_id: str, student_id: str, question_id: str, question_type: str,
                     answer: SubmittedAnswer, graded: GradedAttempt, *, at: datetime, expire_at: datetime,
                     handed_in_at: datetime | None = None) -> None:
        # A record without ``handedInAt`` (a draft, or graded before it was kept) is older than any submission.
        not_newer = {"_id": self._id(room_id, student_id, question_id),
                     "handedInAt": {"$not": {"$gt": handed_in_at}} if handed_in_at else {"$exists": False}}
        no_newer_draft = {**not_newer, "draftSavedAt": {"$not": {"$gt": handed_in_at}} if handed_in_at else None}
        grade = {"graded": codec.graded_to_doc(graded), "submittedAt": at, "questionType": question_type,
                 "expireAt": expire_at, **({"handedInAt": handed_in_at} if handed_in_at else {})}
        with_answer = {"$set": {**grade, "answer": codec.answer_to_doc(answer)}}
        new = {"$setOnInsert": {"room": room_id, "sid": student_id, "questionId": question_id, "draftSavedAt": None}}
        try:
            self._subs.update_one(no_newer_draft, {**with_answer, **new}, upsert=True)
        except DuplicateKeyError:   # newer work is on record, or a first draft was saved at the same moment
            if not self._subs.update_one(no_newer_draft, with_answer).matched_count:
                self._subs.update_one(not_newer, {"$set": grade})

    def for_student(self, room_id: str, student_id: str) -> list[SubmissionRecord]:
        return [codec.submission_from_doc(d) for d in self._subs.find({"room": room_id, "sid": student_id})]

    def for_room(self, room_id: str) -> list[SubmissionRecord]:
        return [codec.submission_from_doc(d) for d in self._subs.find({"room": room_id})]

    def record_choices(self, records: list[SubmissionRecord]) -> None:
        # Choices are right, wrong or partly right: a whole room needs only a few distinct updates.
        same: dict[tuple[GradedAttempt | None, datetime | None], list[str]] = defaultdict(list)
        for r in records:
            same[r.graded, r.submitted_at].append(self._id(r.room_id, r.student_id, r.question_id))
        for (graded, at), ids in same.items():
            self._subs.update_many({"_id": {"$in": ids}},
                                   {"$set": {"graded": codec.graded_to_doc(graded) if graded else None, "submittedAt": at}})

    def outcomes(self, room_id: str) -> list[SubmissionRecord]:
        found = self._subs.find({"room": room_id}, {"answer.code": 0, "answer.query": 0})
        return [codec.submission_from_doc(d) for d in found]


class MongoRevealBudgetRepository:
    def __init__(self, collection: Collection) -> None:
        self._budgets = _room_indexed(collection)

    @staticmethod
    def _id(room_id: str, student_id: str, question_id: str) -> str:
        return f"{room_id}:{student_id}:{question_id}"

    def reserve(self, room_id: str, student_id: str, question_id: str, *, limit: int, expire_at: datetime) -> bool:
        key = self._id(room_id, student_id, question_id)
        try:
            self._budgets.insert_one({"_id": key, "room": room_id, "used": 0, "expireAt": expire_at})
        except DuplicateKeyError:
            pass
        doc = self._budgets.find_one_and_update({"_id": key, "used": {"$lt": limit}}, {"$inc": {"used": 1}},
                                                return_document=ReturnDocument.AFTER)
        return doc is not None

    def refund(self, room_id: str, student_id: str, question_id: str) -> None:
        self._budgets.update_one({"_id": self._id(room_id, student_id, question_id), "used": {"$gt": 0}},
                                 {"$inc": {"used": -1}})

    def used(self, room_id: str, student_id: str, question_id: str) -> int:
        doc = self._budgets.find_one({"_id": self._id(room_id, student_id, question_id)}) or {}
        return int(doc.get("used") or 0)


class MongoDatasetRepository:
    def __init__(self, collection: Collection) -> None:
        self._datasets = _room_indexed(collection)

    def insert(self, room_id: str, dataset: Dataset, *, expire_at: datetime) -> None:
        meta = dataset.meta
        self._datasets.insert_one({"_id": f"{room_id}:{meta.id}", "room": room_id, "datasetId": meta.id,
                                   "name": meta.name, "collection": meta.collection, "docCount": meta.doc_count,
                                   "createdAt": meta.created_at, "documents": list(dataset.documents),
                                   "expireAt": expire_at})

    def get(self, room_id: str, dataset_id: str) -> Dataset | None:
        doc = self._datasets.find_one({"_id": f"{room_id}:{dataset_id}"})
        return self._from_doc(doc) if doc else None

    def many(self, room_id: str, dataset_ids: list[str]) -> list[Dataset]:
        docs = self._datasets.find({"_id": {"$in": [f"{room_id}:{d}" for d in dataset_ids]}})
        by_id = {doc["datasetId"]: self._from_doc(doc) for doc in docs}
        return [by_id[d] for d in dataset_ids if d in by_id]

    def delete(self, room_id: str, dataset_id: str) -> None:
        self._datasets.delete_one({"_id": f"{room_id}:{dataset_id}"})

    @staticmethod
    def _from_doc(doc: dict) -> Dataset:
        meta = codec.DatasetMeta(doc["datasetId"], doc.get("name", ""), doc.get("collection", ""),
                                 int(doc.get("docCount") or 0), codec.aware(doc.get("createdAt")))
        return Dataset(meta, tuple(doc.get("documents") or ()))


class MongoAnswerKeyRepository:
    def __init__(self, collection: Collection) -> None:
        self._keys = _room_indexed(collection)

    def put(self, room_id: str, key: AnswerKey, *, expire_at: datetime) -> None:
        doc = codec.answer_key_to_doc(room_id, key)
        self._keys.replace_one({"_id": doc["_id"]}, {**doc, "expireAt": expire_at}, upsert=True)

    def get(self, room_id: str, question_id: str) -> AnswerKey | None:
        doc = self._keys.find_one({"_id": f"{room_id}:{question_id}"})
        return codec.answer_key_from_doc(doc) if doc else None

    def for_room(self, room_id: str) -> dict[str, AnswerKey]:
        return {doc["questionId"]: codec.answer_key_from_doc(doc) for doc in self._keys.find({"room": room_id})}

    def delete(self, room_id: str, question_ids: list[str]) -> None:
        if question_ids:
            self._keys.delete_many({"_id": {"$in": [f"{room_id}:{q}" for q in question_ids]}})


class MongoRoomDataStore:
    def __init__(self, db: Database) -> None:
        self._db = db

    def extend_retention(self, room_id: str, expire_at: datetime) -> None:
        self._db[EXAMS].update_one({"_id": room_id}, {"$set": {"expireAt": expire_at}})
        for name in CHILD_COLLECTIONS:
            self._db[name].update_many({"room": room_id}, {"$set": {"expireAt": expire_at}})

    def delete_room(self, room_id: str) -> None:
        for name in CHILD_COLLECTIONS:
            self._db[name].delete_many({"room": room_id})
        self._db[EXAMS].delete_one({"_id": room_id})
