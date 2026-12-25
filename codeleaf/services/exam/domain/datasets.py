"""Mentor-uploaded datasets for query questions, and frozen answer keys."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from codeleaf.common.errors import PayloadTooLarge, ValidationFailed
from codeleaf.contracts.assessment import QuestionType

MAX_DATASETS = 20
MAX_DOCUMENTS = 5000
MAX_DATASET_BYTES = 4 * 1024 * 1024
#: Rows/documents kept in a frozen answer key (one cap, one place).
ANSWER_KEY_LIMIT = 2000
SCHEMA_SAMPLE = 50
PREVIEW_ROWS = 5
_COLLECTION = re.compile(r"[^a-z0-9_]")


@dataclass(frozen=True)
class DatasetMeta:
    id: str
    name: str
    collection: str
    doc_count: int
    created_at: datetime | None = None


@dataclass(frozen=True)
class Dataset:
    meta: DatasetMeta
    documents: tuple[dict[str, Any], ...] = ()


class DatasetPolicy:
    @staticmethod
    def collection_name(name: str) -> str:
        """``"Sales Orders"`` -> ``"salesorders"``: the name queries use."""
        collection = _COLLECTION.sub("", (name or "").strip().lower())
        if not collection or not collection[0].isalpha():
            raise ValidationFailed("Dataset names must start with a letter and use letters, digits or '_'")
        return collection[:64]

    @staticmethod
    def validate_documents(documents: list[Any]) -> list[dict[str, Any]]:
        """Checked documents, with Extended JSON scalars (``{"$oid": ...}``) flattened."""
        if not isinstance(documents, list):
            raise ValidationFailed("documents must be a JSON array of objects")
        if len(documents) > MAX_DOCUMENTS:
            raise PayloadTooLarge(f"A dataset holds at most {MAX_DOCUMENTS} documents")
        if any(not isinstance(doc, dict) for doc in documents):
            raise ValidationFailed("Every document must be a JSON object")
        size = len(json.dumps(documents, default=str))
        if size > MAX_DATASET_BYTES:
            raise PayloadTooLarge("A dataset must be smaller than 4 MB")
        return [_normalised(doc) for doc in documents]

    @staticmethod
    def infer_fields(documents: tuple[dict[str, Any], ...]) -> dict[str, str]:
        fields: dict[str, str] = {}
        for doc in documents[:SCHEMA_SAMPLE]:
            for key, value in doc.items():
                fields.setdefault(key, _type_name(value))
        return fields


_EXTENDED_SCALARS = {"$oid", "$date", "$numberLong", "$numberInt", "$numberDouble", "$numberDecimal"}


def _normalised(value: Any) -> Any:
    if isinstance(value, dict):
        if len(value) == 1 and next(iter(value)) in _EXTENDED_SCALARS:
            inner = next(iter(value.values()))
            return inner.get("$numberLong", inner) if isinstance(inner, dict) else inner
        result = {}
        for key, inner in value.items():
            if not isinstance(key, str) or key.startswith("$") or "." in key:
                raise ValidationFailed(f"Field names may not start with '$' or contain '.': {key!r}")
            result[key] = _normalised(inner)
        return result
    if isinstance(value, list):
        return [_normalised(inner) for inner in value]
    return value


def _type_name(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int | float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return type(value).__name__


@dataclass(frozen=True)
class AnswerKey:
    """The frozen expected result of a query question (never shown to students)."""

    question_id: str
    kind: str                          # QuestionType value: "mongo_query" | "sql_query"
    query: str
    dataset_ids: tuple[str, ...]
    count: int                         # rows the expected query produced (before the cap)
    documents: tuple[Any, ...] = ()    # mongo
    columns: tuple[str, ...] = ()      # sql
    rows: tuple[tuple[Any, ...], ...] = field(default_factory=tuple)  # sql
    frozen_at: datetime | None = None

    @property
    def is_sql(self) -> bool:
        return self.kind == QuestionType.SQL_QUERY.value

    @property
    def preview(self) -> list[Any]:
        return list(self.rows[:PREVIEW_ROWS]) if self.is_sql else list(self.documents[:PREVIEW_ROWS])
