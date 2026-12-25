"""Built-in snippets from the JSON file bundled with the service (read once, lazily)."""

from __future__ import annotations

import json
import threading
from pathlib import Path

from codeleaf.common.logging import get_logger
from codeleaf.services.mongo_playground.domain.snippets import Snippet

log = get_logger(__name__)


class JsonSnippetSource:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._snippets: tuple[Snippet, ...] | None = None
        self._lock = threading.Lock()

    def load(self) -> list[Snippet]:
        if self._snippets is None:
            with self._lock:
                if self._snippets is None:
                    self._snippets = tuple(self._read())
        return list(self._snippets)

    def _read(self) -> list[Snippet]:
        try:
            items = json.loads(self._path.read_text(encoding="utf-8")).get("snippets", [])
        except (OSError, ValueError, AttributeError) as exc:
            log.error("snippets_unreadable", path=str(self._path), error=str(exc))
            return []
        return [Snippet(name=str(item.get("name", "")), prefix=str(item.get("prefix", "")),
                        body=str(item.get("body", "")), description=str(item.get("description", "")),
                        category=str(item.get("category") or "General"),
                        tags=tuple(str(tag) for tag in item.get("tags") or ()))
                for item in items if isinstance(item, dict)]
