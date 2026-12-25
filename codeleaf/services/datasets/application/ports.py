"""What the dataset catalog needs from storage."""

from __future__ import annotations

from typing import Any, Protocol


class DatasetSource(Protocol):
    def load_all(self) -> dict[str, list[dict[str, Any]]]:
        """Every dataset by name, with BSON types decoded. Called once."""
