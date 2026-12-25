"""The dataset catalog: loads the source lazily, once, into an immutable cache."""

from __future__ import annotations

import threading
from typing import Any

from codeleaf.common.errors import NotFound
from codeleaf.common.logging import get_logger
from codeleaf.contracts.datasets import DatasetInfo
from codeleaf.services.datasets.application.ports import DatasetSource
from codeleaf.services.datasets.domain.model import Dataset

log = get_logger(__name__)


class BundledDatasetCatalog:
    """Implements ``contracts.datasets.DatasetCatalog``."""

    def __init__(self, source: DatasetSource) -> None:
        self._source = source
        self._datasets: dict[str, Dataset] | None = None
        self._lock = threading.Lock()

    def list(self) -> list[DatasetInfo]:
        return [DatasetInfo(name=d.name, document_count=d.document_count)
                for d in sorted(self._loaded().values(), key=lambda d: d.name)]

    def documents(self, name: str) -> list[dict[str, Any]]:
        dataset = self._loaded().get(name)
        if dataset is None:
            raise NotFound(f"Dataset {name!r} not found")
        return dataset.documents()

    def _loaded(self) -> dict[str, Dataset]:
        if self._datasets is None:
            with self._lock:
                if self._datasets is None:
                    loaded = {name: Dataset.of(name, docs) for name, docs in self._source.load_all().items()}
                    log.info("datasets_loaded", datasets=sorted(loaded))
                    self._datasets = loaded
        return self._datasets
