from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class CollectionSummary:
    name: str
    count: int


@dataclass(frozen=True)
class CollectionSchema:
    collection: str
    count: int
    fields: dict[str, list[str]] = field(default_factory=dict)


@dataclass(frozen=True)
class CustomCollectionLimits:
    max_collections: int = 20
    max_documents: int = 5000
