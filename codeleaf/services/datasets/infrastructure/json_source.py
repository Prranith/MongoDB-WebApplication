"""Reads datasets from a directory of Extended-JSON files (one collection per file)."""

from __future__ import annotations

from datetime import UTC
from pathlib import Path
from typing import Any

from bson import json_util

from codeleaf.common.logging import get_logger
from codeleaf.services.datasets.domain.model import is_valid_dataset_name

log = get_logger(__name__)

_JSON_OPTIONS = json_util.JSONOptions(tz_aware=True, tzinfo=UTC)


class JsonDirectorySource:
    def __init__(self, directory: Path) -> None:
        self._directory = directory

    def load_all(self) -> dict[str, list[dict[str, Any]]]:
        datasets: dict[str, list[dict[str, Any]]] = {}
        for path in sorted(self._directory.glob("*.json")):
            name = path.stem
            if not is_valid_dataset_name(name):
                log.warning("dataset_skipped", file=path.name, reason="invalid name")
                continue
            try:
                datasets[name] = _documents(json_util.loads(path.read_text(encoding="utf-8"),
                                                            json_options=_JSON_OPTIONS))
            except (OSError, ValueError, TypeError) as exc:
                log.error("dataset_unreadable", file=path.name, error=str(exc))
        return datasets


def _documents(value: Any) -> list[dict[str, Any]]:
    items = value if isinstance(value, list) else [value]
    return [item for item in items if isinstance(item, dict)]
