"""Bundled practice datasets. Provided by ``services.datasets``."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol


@dataclass(frozen=True)
class DatasetInfo:
    name: str
    document_count: int


class DatasetCatalog(Protocol):
    def list(self) -> list[DatasetInfo]: ...

    def documents(self, name: str) -> list[dict[str, Any]]:
        """A fresh deep copy of the dataset's documents (BSON types decoded).

        Raises ``NotFound`` for an unknown dataset. Callers may mutate the copy.
        """
