"""What the web root contains and which URL maps to which file."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from enum import Enum
from pathlib import PurePosixPath
from types import MappingProxyType

#: Indexable content pages: URL path -> file under WEB_ROOT.
CONTENT_PAGES: Mapping[str, PurePosixPath] = MappingProxyType({
    "about": PurePosixPath("pages/about.html"),
    "faq": PurePosixPath("pages/faq.html"),
    "privacy": PurePosixPath("pages/privacy.html"),
    "terms": PurePosixPath("pages/terms.html"),
    "contact": PurePosixPath("pages/contact.html"),
    "guides/sql-playground": PurePosixPath("pages/guides-sql-playground.html"),
    "guides/mongodb-playground": PurePosixPath("pages/guides-mongodb-playground.html"),
})

APP_SHELL = PurePosixPath("index.html")
ADMIN_DIR = "admin"
ADMIN_SHELL = PurePosixPath("admin/index.html")


class Outcome(str, Enum):
    FILE = "file"            # serve the file
    NOT_FOUND = "not_found"  # 404 page
    NOT_BUILT = "not_built"  # an app shell that does not exist yet -> 503 page


@dataclass(frozen=True)
class Resolution:
    outcome: Outcome
    relative: PurePosixPath | None = None

    @classmethod
    def file(cls, relative: PurePosixPath) -> Resolution:
        return cls(Outcome.FILE, relative)

    @classmethod
    def not_found(cls) -> Resolution:
        return cls(Outcome.NOT_FOUND)

    @classmethod
    def not_built(cls) -> Resolution:
        return cls(Outcome.NOT_BUILT)
