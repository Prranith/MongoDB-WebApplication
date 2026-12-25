"""What the web use cases need: read-only access to files under the web root."""

from __future__ import annotations

from pathlib import Path, PurePosixPath
from typing import Protocol


class StaticFiles(Protocol):
    def find(self, relative: PurePosixPath) -> Path | None:
        """The regular file at ``relative`` inside the root, or None.

        Must return None for anything that resolves outside the root
        (symlinks included) and for hidden files.
        """
