"""URL-to-response resolution as a Chain of Responsibility.

Each resolver either answers (a :class:`Resolution`) or passes (None) to the
next. New kinds of pages are added by inserting a resolver, not by editing
an if/elif chain.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Protocol

from codeleaf.contracts import room_ids
from codeleaf.services.web.application.ports import StaticFiles
from codeleaf.services.web.domain.optimize import BUILT_DIR, OptimizedSite
from codeleaf.services.web.domain.paths import RequestPath
from codeleaf.services.web.domain.policies import STATIC_EXTENSIONS
from codeleaf.services.web.domain.routes import (
    ADMIN_PREFIX,
    ADMIN_SHELL,
    APP_ROUTES,
    APP_SHELL,
    CONTENT_PAGES,
    INVITE_ROUTES,
    WORKSPACE_PREFIX,
    Resolution,
)

#: Which kind of room owns a number ("exam", "meeting"), or None.
RoomKindLookup = Callable[[str], str | None]
#: The optimized site currently served.
SiteLookup = Callable[[], OptimizedSite]


class Resolver(Protocol):
    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None: ...


class BuiltAssetResolver:
    """``/_b/<name>.<hash>.<ext>`` -> a fingerprinted bundle, stylesheet or icon of the optimized site."""

    def __init__(self, site: SiteLookup | None) -> None:
        self._site = site

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        if path.under(BUILT_DIR) is None:
            return None
        if self._site is not None and self._site().asset(path.relative) is not None:
            return Resolution.built(path.relative)
        return Resolution.not_found()


class ContentPageResolver:
    """``/about``, ``/faq``, ``/guides/...`` -> ``site-pages/<name>.html``."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        page = CONTENT_PAGES.get(path.text)
        if page is None:
            return None
        return Resolution.file(page) if files.find(page) else Resolution.not_found()


class FaviconResolver:
    """``/favicon.ico`` -> 204: the shell declares its icons itself."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        return Resolution.empty() if path.text == "favicon.ico" else None


class AdminResolver:
    """``/admin`` -> the admin console page; ``/admin/<file>`` -> that file of ``admin/`` or the web root."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        rest = path.under(ADMIN_PREFIX)
        if rest is None:
            return None
        if rest.is_root:
            return Resolution.file(ADMIN_SHELL) if files.find(ADMIN_SHELL) else Resolution.not_built()
        if rest.segments[0] == "api":
            return Resolution.not_found()
        found = next((file for file in (ADMIN_PREFIX / rest.relative, rest.relative) if files.find(file)), None)
        return Resolution.file(found) if found else Resolution.not_found()


class AppRouteResolver:
    """The app shell's named screens: ``/``, ``/workspace``, ``/examportal``, ``/workspaceide/faq``..."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        route = APP_ROUTES.get(path.text)
        if route is not None:
            return Resolution.shell(route)
        if path.under(WORKSPACE_PREFIX) is not None:  # an unknown workspace content page
            return Resolution.not_found()
        return None


class SubmissionResolver:
    """``/<studentId>/submission`` -> the exam paper screen (the client reads the id)."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        if len(path.segments) == 2 and path.segments[1] == "submission":
            return Resolution.shell(APP_ROUTES["exampaper"])
        return None


class MeetingRoomResolver:
    """``/meeting/<meetingId>/<userId>`` -> the join screen with that room preselected."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        rest = path.under("meeting")
        if rest is None or len(rest.segments) != 2:
            return None
        meeting_id, user_id = rest.segments
        return Resolution.shell(APP_ROUTES["joinmeet"],
                                __CODELEAF_MEETING_ROOM={"meetingId": meeting_id, "userId": user_id})


class InviteResolver:
    """``/j/<roomId>`` -> the join screen of whichever kind of room owns the number."""

    def __init__(self, kind_of: RoomKindLookup | None = None) -> None:
        self._kind_of = kind_of

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        rest = path.under("j")
        if rest is None or len(rest.segments) != 1:
            return None
        room_id = room_ids.normalize(rest.segments[0])
        kind = ""
        if room_ids.is_valid(room_id):
            kind = self._lookup(room_id)
        else:
            room_id = ""
        route = APP_ROUTES[INVITE_ROUTES[kind]] if kind in INVITE_ROUTES else APP_ROUTES[""]
        invite = {"roomId": room_id, "kind": kind, "display": room_ids.display(room_id) if room_id else ""}
        return Resolution.shell(route, __CODELEAF_INVITE=invite)

    def _lookup(self, room_id: str) -> str:
        if self._kind_of is None:
            return ""
        try:
            kind = self._kind_of(room_id)
        except Exception:  # noqa: BLE001 - an unknown kind just opens the home screen
            return ""
        return getattr(kind, "value", kind) or ""


class ExistingFileResolver:
    """Any other existing file: ``/style.css``, ``/js/**``, ``/assets/**``, ``/robots.txt``..."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        if path.is_root:
            return None
        return Resolution.file(path.relative) if files.find(path.relative) else None


class NestedShellAssetResolver:
    """The shell's relative URLs (``style.css``, ``js/...``, ``assets/...``) from a nested screen.

    ``/j/<id>``, ``/meeting/<id>/<user>`` and ``/<student>/submission`` serve the shell one or two
    folders deep, so the browser asks for ``/j/style.css`` or ``/meeting/<id>/js/main.js``. The
    classic server inlined its stylesheet and scripts into the shell; here those requests get the
    web-root file instead, so the nested screens look and work like the top-level ones.
    """

    ROOTS = frozenset({"style.css", "image.png", "js", "assets"})
    MAX_DEPTH = 2

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        if path.suffix not in STATIC_EXTENSIONS:
            return None
        for depth in range(1, self.MAX_DEPTH + 1):
            rest = RequestPath(path.segments[depth:])
            if len(rest.segments) and rest.segments[0] in self.ROOTS and files.find(rest.relative):
                return Resolution.file(rest.relative)
        return None


class ShellFallbackResolver:
    """Anything else is a client-side route: the plain shell, unless it looks like a missing file."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        if path.suffix in STATIC_EXTENSIONS or path.under("assets") is not None:
            return Resolution.not_found()
        return Resolution.file(APP_SHELL) if files.find(APP_SHELL) else Resolution.not_built()


def default_chain(kind_of: RoomKindLookup | None = None, site: SiteLookup | None = None) -> tuple[Resolver, ...]:
    # Nested assets come before the nested screens, which would otherwise read ``style.css`` as an id.
    return (BuiltAssetResolver(site), ContentPageResolver(), FaviconResolver(), AdminResolver(), AppRouteResolver(),
            ExistingFileResolver(), NestedShellAssetResolver(), SubmissionResolver(), MeetingRoomResolver(),
            InviteResolver(kind_of), ShellFallbackResolver())
