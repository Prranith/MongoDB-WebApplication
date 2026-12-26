"""What the web root contains and which URL maps to which file or app screen.

The web root holds the classic single-page app: ``index.html`` is one shell
that opens a different screen per URL. The server tells the shell which
screen to open by injecting a small bootstrap object (see
:mod:`codeleaf.services.web.domain.shell`).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import Enum
from pathlib import PurePosixPath
from types import MappingProxyType
from typing import Any

#: Indexable content pages: URL path -> file under WEB_ROOT.
CONTENT_PAGES: Mapping[str, PurePosixPath] = MappingProxyType({
    "about": PurePosixPath("site-pages/about.html"),
    "faq": PurePosixPath("site-pages/faq.html"),
    "privacy": PurePosixPath("site-pages/privacy.html"),
    "terms": PurePosixPath("site-pages/terms.html"),
    "contact": PurePosixPath("site-pages/contact.html"),
    "guides/sql-playground": PurePosixPath("site-pages/guides-sql-playground.html"),
    "guides/mongodb-playground": PurePosixPath("site-pages/guides-mongodb-playground.html"),
})

APP_SHELL = PurePosixPath("index.html")
ADMIN_SHELL = PurePosixPath("admin.html")
ADMIN_PREFIX = "admin"
WORKSPACE_PREFIX = "workspaceide"


@dataclass(frozen=True)
class ShellRoute:
    """Which screen the app shell opens (``window.__CODELEAF_ROUTE``)."""

    name: str
    initial: str
    content: str | None = None  # a content page shown inside the workspace shell

    def bootstrap(self) -> dict[str, str]:
        data = {"name": self.name, "initial": self.initial}
        if self.content:
            data["content"] = self.content
        return data


def _route(name: str, initial: str | None = None) -> ShellRoute:
    return ShellRoute(name, initial or name)


#: Browser entry points of the app shell: URL path ("" is "/") -> screen.
APP_ROUTES: Mapping[str, ShellRoute] = MappingProxyType({
    "": _route("home"),
    "home": _route("home"),
    "workspaceide": _route("workspace"),
    "workspace": _route("workspace"),
    "dbexplorer": _route("dbexplorer", "db"),
    "history": _route("history"),
    "guide": _route("guide"),
    "search": _route("search"),
    "examportal": _route("examportal"),
    "createRoom": _route("create-room"),
    "createExam": _route("create-exam"),
    "liveLeaderBoard": _route("leaderboard"),
    "joinexam": _route("join-exam"),
    "exampaper": _route("exam-paper"),
    "offlineViewer": _route("offline-viewer"),
    "meeting": _route("meeting"),
    "createMeet": _route("create-meeting"),
    "joinmeet": _route("join-meeting"),
    # Content pages opened inside the workspace shell (not indexed there).
    **{f"{WORKSPACE_PREFIX}/{page}": ShellRoute("workspace-content", "workspace", content=f"/{page}")
       for page in CONTENT_PAGES},
})

#: Invite links open the join screen of the room's kind.
INVITE_ROUTES: Mapping[str, str] = MappingProxyType({"exam": "joinexam", "meeting": "joinmeet"})


class Outcome(str, Enum):
    FILE = "file"            # serve the file as is
    SHELL = "shell"          # render the app shell for a screen
    EMPTY = "empty"          # 204 (e.g. /favicon.ico)
    NOT_FOUND = "not_found"  # 404 page
    NOT_BUILT = "not_built"  # an app shell that does not exist -> 503 page
    BUILT = "built"          # a fingerprinted file of the optimized site (``_b/...``)


@dataclass(frozen=True)
class Resolution:
    outcome: Outcome
    relative: PurePosixPath | None = None
    route: ShellRoute | None = None
    globals: Mapping[str, Any] = field(default_factory=dict)  # extra window.* values for the shell

    @classmethod
    def file(cls, relative: PurePosixPath) -> Resolution:
        return cls(Outcome.FILE, relative)

    @classmethod
    def shell(cls, route: ShellRoute, **globals_: Any) -> Resolution:
        return cls(Outcome.SHELL, APP_SHELL, route, MappingProxyType(dict(globals_)))

    @classmethod
    def built(cls, relative: PurePosixPath) -> Resolution:
        return cls(Outcome.BUILT, relative)

    @classmethod
    def empty(cls) -> Resolution:
        return cls(Outcome.EMPTY)

    @classmethod
    def not_found(cls) -> Resolution:
        return cls(Outcome.NOT_FOUND)

    @classmethod
    def not_built(cls) -> Resolution:
        return cls(Outcome.NOT_BUILT)
