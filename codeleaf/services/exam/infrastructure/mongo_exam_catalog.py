"""``ExamCatalog`` over the ``exams`` collection: read-side lists and counts.

Rows are summaries: the paper's change history (``paperAudit``) is never loaded.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pymongo import DESCENDING

from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.infrastructure import codec
from codeleaf.services.exam.infrastructure.mongo_exams import ExamCollection

_SUMMARY_PROJECTION = {"paperAudit": 0}


class MongoExamCatalog(ExamCollection):
    """``ExamCatalog``: the mentor's own list and the operators' views."""

    def list(self, *, status: str = "", before: datetime | None = None, limit: int = 50) -> list[Exam]:
        query: dict[str, Any] = {}
        if status:
            query["status"] = status
        if before is not None:
            query["createdAt"] = {"$lt": before}
        return self._summaries(self._exams.find(query, _SUMMARY_PROJECTION)
                               .sort("createdAt", DESCENDING).limit(max(1, limit)))

    def hosted_by(self, user_id: str, *, limit: int = 200) -> list[Exam]:
        return self._summaries(self._exams.find({"mentorId": user_id}, _SUMMARY_PROJECTION)
                               .sort("createdAt", DESCENDING).limit(limit))

    def hosted_page(self, user_id: str, *, statuses: tuple[str, ...] = (), limit: int = 20,
                    before: tuple[datetime, str] | None = None) -> list[Exam]:
        query = _hosted_query(user_id, statuses)
        if before is not None:
            created, room = before
            query["$or"] = [{"createdAt": {"$lt": created}}, {"createdAt": created, "_id": {"$lt": room}}]
        return self._summaries(self._exams.find(query, _SUMMARY_PROJECTION)
                               .sort([("createdAt", DESCENDING), ("_id", DESCENDING)]).limit(max(1, limit)))

    def count_hosted(self, user_id: str, *, statuses: tuple[str, ...] = ()) -> int:
        return self._exams.count_documents(_hosted_query(user_id, statuses))

    def count_by_status(self) -> dict[str, int]:
        return {status.value: self._exams.count_documents({"status": status.value}) for status in ExamStatus}

    @staticmethod
    def _summaries(rows) -> list[Exam]:
        return [codec.exam_from_doc(doc) for doc in rows]


def _hosted_query(user_id: str, statuses: tuple[str, ...]) -> dict[str, Any]:
    query: dict[str, Any] = {"mentorId": user_id}
    if statuses:
        query["status"] = {"$in": list(statuses)}
    return query
