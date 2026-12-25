"""The mentor's datasets: uploading, deleting, and the schema preview everyone in the exam sees.

Frozen answer keys live in :mod:`.answer_keys`; queries over the datasets in
:mod:`.dataset_queries`.
"""

from __future__ import annotations

from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict
from codeleaf.common.ids import short_hex
from codeleaf.common.security import Principal
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.ports import DatasetLinks, DatasetRepository
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.domain.datasets import MAX_DATASETS, PREVIEW_ROWS, Dataset, DatasetMeta, DatasetPolicy
from codeleaf.services.exam.domain.lifecycle import ExamStatus, Operation


class DatasetService:
    """Keeps the dataset documents and the exam's list of them in step."""

    def __init__(self, datasets: DatasetRepository, links: DatasetLinks, access: ExamAccess, clock: Clock,
                 retention: RetentionKeeper) -> None:
        self._datasets = datasets
        self._links = links
        self._access = access
        self._clock = clock
        self._retention = retention

    # Mentor ------------------------------------------------------------------
    def upload(self, room_id: str, principal: Principal, name: str, documents: list[Any]) -> DatasetMeta:
        exam = self._access.as_mentor(room_id, principal)
        exam.require(Operation.EDIT_DATASETS)
        clean_name = " ".join((name or "").split())[:80]
        collection = DatasetPolicy.collection_name(clean_name)
        docs = DatasetPolicy.validate_documents(documents)
        if any(meta.collection == collection for meta in exam.datasets):
            raise Conflict(f"A dataset named {collection} already exists", code="DATASET_EXISTS")
        meta = DatasetMeta(short_hex(8), clean_name, collection, len(docs), self._clock.now())
        self._datasets.insert(exam.room_id, Dataset(meta, tuple(docs)), expire_at=self._retention.expire_at(exam))
        if not self._links.add_dataset(exam.room_id, meta, max_count=MAX_DATASETS):
            self._datasets.delete(exam.room_id, meta.id)
            raise Conflict(f"An exam holds at most {MAX_DATASETS} datasets with distinct names",
                           code="DATASET_LIMIT")
        return meta

    def delete(self, room_id: str, principal: Principal, dataset_id: str) -> None:
        exam = self._access.as_mentor(room_id, principal)
        exam.require(Operation.DELETE_DATASET)
        exam.dataset(dataset_id)
        users = [q.id for q in exam.paper.questions if q.query and dataset_id in q.query.dataset_ids]
        # After the exam the paper is final: the mentor may tidy datasets up (as the original product allowed).
        if users and exam.status is not ExamStatus.ENDED:
            raise Conflict("Questions still use this dataset", code="DATASET_IN_USE", details={"questionIds": users})
        self._links.remove_dataset(exam.room_id, dataset_id)
        self._datasets.delete(exam.room_id, dataset_id)

    # Mentor and participants --------------------------------------------------
    def schema(self, room_id: str, principal: Principal, dataset_id: str) -> dict[str, Any]:
        viewer = self._access.as_mentor_or_participant(room_id, principal)
        if not viewer.is_mentor:
            viewer.exam.require(Operation.QUERY)
        meta = viewer.exam.dataset(dataset_id)
        dataset = self._datasets.get(viewer.exam.room_id, dataset_id)
        documents = dataset.documents if dataset else ()
        return {"datasetId": meta.id, "name": meta.name, "collection": meta.collection, "docCount": meta.doc_count,
                "fields": DatasetPolicy.infer_fields(documents), "sample": list(documents[:PREVIEW_ROWS])}
