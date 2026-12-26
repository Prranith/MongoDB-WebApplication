"""The web use case: decide what to send for a browser GET."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

from codeleaf.services.web.application.ports import StaticFiles
from codeleaf.services.web.application.resolvers import Resolver, RoomKindLookup, default_chain
from codeleaf.services.web.application.site import SiteCache
from codeleaf.services.web.domain import policies
from codeleaf.services.web.domain.optimize import APP_PAGE
from codeleaf.services.web.domain.paths import RequestPath, UnsafePath
from codeleaf.services.web.domain.routes import Outcome, Resolution
from codeleaf.services.web.domain.shell import render_shell


@dataclass(frozen=True)
class Delivery:
    """A framework-free description of the response."""

    outcome: Outcome
    file: Path | None = None
    body: str | None = None  # a rendered page, sent instead of ``file``
    media_type: str = "text/html; charset=utf-8"
    headers: dict[str, str] = field(default_factory=dict)
    content: bytes | None = None  # a fingerprinted file of the optimized site


class WebService:
    def __init__(self, files: StaticFiles, resolvers: Sequence[Resolver] | None = None, *,
                 kind_of: RoomKindLookup | None = None, site: SiteCache | None = None) -> None:
        self._files = files
        self._site = site or SiteCache(files)
        self._resolvers = (tuple(resolvers) if resolvers is not None
                           else default_chain(kind_of, site=self._site.current))

    def deliver(self, raw_path: str) -> Delivery:
        """What to send for ``raw_path`` (never an ``/api`` path: the caller keeps those JSON)."""
        try:
            path = RequestPath.parse(raw_path)
        except UnsafePath:
            return self._page(Outcome.NOT_FOUND)
        resolution = self._resolve(path)
        if resolution.outcome is Outcome.BUILT and resolution.relative is not None:
            return self._built(resolution)
        if resolution.outcome not in (Outcome.FILE, Outcome.SHELL) or resolution.relative is None:
            return self._page(resolution.outcome)
        file = self._files.find(resolution.relative)
        if file is None:  # no shell at all (not built), or removed between resolution and delivery
            return self._page(Outcome.NOT_BUILT if resolution.outcome is Outcome.SHELL else Outcome.NOT_FOUND)
        relative = resolution.relative
        if resolution.outcome is Outcome.SHELL and resolution.route is not None:
            shell = self._site.current().page(APP_PAGE) or file.read_text(encoding="utf-8")
            body = render_shell(shell, resolution.route, resolution.globals)
            headers = {"Cache-Control": policies.REVALIDATE, **policies.HTML_SECURITY_HEADERS}
            return Delivery(Outcome.SHELL, body=body, headers=headers)
        html = policies.is_html(relative)
        headers = {"Cache-Control": policies.cache_control(relative),
                   **(policies.HTML_SECURITY_HEADERS if html else policies.SECURITY_HEADERS)}
        page = self._site.current().page(relative) if html else None
        if page is not None:  # a page of the optimized site: the same page, lighter to load
            return Delivery(Outcome.SHELL, body=page, headers=headers)
        return Delivery(Outcome.FILE, file=file, media_type=policies.media_type(relative), headers=headers)

    def _built(self, resolution: Resolution) -> Delivery:
        relative = resolution.relative
        content = self._site.current().asset(relative)
        if content is None:  # rebuilt between resolution and delivery
            return self._page(Outcome.NOT_FOUND)
        headers = {"Cache-Control": policies.cache_control(relative), **policies.SECURITY_HEADERS}
        return Delivery(Outcome.BUILT, content=content, media_type=policies.media_type(relative), headers=headers)

    def _resolve(self, path: RequestPath) -> Resolution:
        for resolver in self._resolvers:
            found = resolver.resolve(path, self._files)
            if found is not None:
                return found
        return Resolution.not_found()

    @staticmethod
    def _page(outcome: Outcome) -> Delivery:
        cache = "no-store" if outcome is Outcome.NOT_BUILT else policies.REVALIDATE
        if outcome is Outcome.EMPTY:
            return Delivery(outcome, headers={"Cache-Control": policies.DEFAULT})
        return Delivery(outcome, headers={"Cache-Control": cache, **policies.HTML_SECURITY_HEADERS})
