"""The optimized site the app serves, rebuilt only when a source file changes."""

from __future__ import annotations

import json
import threading
from collections.abc import Callable
from pathlib import Path, PurePosixPath

from codeleaf.services.web.application.ports import StaticFiles
from codeleaf.services.web.domain.optimize import OptimizedSite, SiteOptimizer
from codeleaf.services.web.domain.routes import CONTENT_PAGES

#: The image hashes the last build recorded, in the derived folder (see ``OptimizedSite.versions``).
VERSIONS_FILE = "versions.json"
#: A file's identity for change detection: (modified time in ns, size), or None when missing.
Signature = tuple[tuple[str, tuple[int, int] | None], ...]


def content_page_files() -> list[PurePosixPath]:
    return sorted(set(CONTENT_PAGES.values()))


class SiteCache:
    """Builds the :class:`OptimizedSite` once and reuses it while its source files are unchanged.

    On a deployment the files never change, so the site is built once per
    instance. In local development, editing a file under ``web/`` shows up on
    the next page load without a restart.
    """

    def __init__(self, files: StaticFiles, derived_dir: Path | None = None) -> None:
        self._files = files
        self._derived_dir = derived_dir
        self._known_versions = self._load_versions()
        self._lock = threading.Lock()
        self._site: OptimizedSite | None = None
        self._signature: Signature = ()

    def current(self) -> OptimizedSite:
        with self._lock:
            if self._site is None or self._signature != self._signature_of(self._site.sources):
                self._site = SiteOptimizer(self._read, self._read_derived,
                                           known_versions=self._known_versions).build(content_page_files())
                self._signature = self._signature_of(self._site.sources)
            return self._site

    def _read(self, relative: PurePosixPath) -> bytes | None:
        found = self._files.find(relative)
        return found.read_bytes() if found else None

    def _load_versions(self) -> dict[str, str]:
        """The image hashes the build recorded: the deployment leaves the images to the CDN."""
        path = self._derived_dir / VERSIONS_FILE if self._derived_dir else None
        return json.loads(path.read_text(encoding="utf-8")) if path and path.is_file() else {}

    def _read_derived(self, name: str) -> bytes | None:
        if self._derived_dir is None:
            return None
        path = self._derived_dir / name
        return path.read_bytes() if path.is_file() else None

    def _signature_of(self, sources: frozenset[PurePosixPath]) -> Signature:
        return tuple((str(relative), _stat(self._files.find, relative)) for relative in sorted(sources))


def _stat(find: Callable[[PurePosixPath], Path | None], relative: PurePosixPath) -> tuple[int, int] | None:
    found = find(relative)
    if found is None:
        return None
    stat = found.stat()
    return stat.st_mtime_ns, stat.st_size
