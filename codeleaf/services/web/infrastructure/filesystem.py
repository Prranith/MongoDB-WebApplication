"""Static files from a directory on the local disk."""

from __future__ import annotations

from pathlib import Path, PurePosixPath


class LocalStaticFiles:
    def __init__(self, root: Path) -> None:
        self._root = root.resolve()

    def find(self, relative: PurePosixPath) -> Path | None:
        if relative.is_absolute() or any(part.startswith(".") for part in relative.parts if part != "."):
            return None
        try:
            candidate = self._root.joinpath(*relative.parts).resolve()
        except (OSError, RuntimeError, ValueError):
            return None
        if candidate == self._root or not candidate.is_relative_to(self._root):
            return None
        if any(part.startswith(".") for part in candidate.relative_to(self._root).parts):
            return None  # a symlink inside the root that points at a hidden file
        return candidate if candidate.is_file() else None
