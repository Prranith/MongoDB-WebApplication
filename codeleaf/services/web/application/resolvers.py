"""URL-to-file resolution as a Chain of Responsibility.

Each resolver either answers (a :class:`Resolution`) or passes (None) to the
next. New kinds of pages are added by inserting a resolver, not by editing
an if/elif chain.
"""

from __future__ import annotations

from typing import Protocol

from codeleaf.services.web.application.ports import StaticFiles
from codeleaf.services.web.domain.paths import RequestPath
from codeleaf.services.web.domain.policies import STATIC_EXTENSIONS
from codeleaf.services.web.domain.routes import ADMIN_DIR, ADMIN_SHELL, APP_SHELL, CONTENT_PAGES, Resolution


class Resolver(Protocol):
    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None: ...


def _shell(shell, files: StaticFiles) -> Resolution:
    return Resolution.file(shell) if files.find(shell) else Resolution.not_built()


class ContentPageResolver:
    """``/about``, ``/faq``, ``/guides/...`` -> ``pages/<name>.html``."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        page = CONTENT_PAGES.get(path.text)
        if page is None:
            return None
        return Resolution.file(page) if files.find(page) else Resolution.not_found()


class AdminAppResolver:
    """``/admin`` and ``/admin/...``: a file under ``admin/`` or the console shell."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        rest = path.under(ADMIN_DIR)
        if rest is None:
            return None
        if not rest.is_root:
            candidate = path.relative
            if files.find(candidate):
                return Resolution.file(candidate)
            if path.suffix in STATIC_EXTENSIONS:
                return Resolution.not_found()
        return _shell(ADMIN_SHELL, files)


class ExistingFileResolver:
    """Any other existing file: ``/assets/**``, ``/robots.txt``, ``/js/**``..."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        if path.is_root:
            return None
        return Resolution.file(path.relative) if files.find(path.relative) else None


class SpaFallbackResolver:
    """Everything else is a browser route: the app shell, unless it looks like a missing file."""

    def resolve(self, path: RequestPath, files: StaticFiles) -> Resolution | None:
        if path.suffix in STATIC_EXTENSIONS or path.under("assets") is not None:
            return Resolution.not_found()
        return _shell(APP_SHELL, files)


def default_chain() -> tuple[Resolver, ...]:
    return (ContentPageResolver(), AdminAppResolver(), ExistingFileResolver(), SpaFallbackResolver())
