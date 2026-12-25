"""The web use case: decide what to send for a browser GET."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

from codeleaf.services.web.application.ports import StaticFiles
from codeleaf.services.web.application.resolvers import Resolver, default_chain
from codeleaf.services.web.domain import policies
from codeleaf.services.web.domain.paths import RequestPath, UnsafePath
from codeleaf.services.web.domain.routes import Outcome, Resolution


@dataclass(frozen=True)
class Delivery:
    """A framework-free description of the response."""

    outcome: Outcome
    file: Path | None = None
    media_type: str = "text/html; charset=utf-8"
    headers: dict[str, str] = field(default_factory=dict)


class WebService:
    def __init__(self, files: StaticFiles, resolvers: Sequence[Resolver] | None = None) -> None:
        self._files = files
        self._resolvers = tuple(resolvers) if resolvers is not None else default_chain()

    def deliver(self, raw_path: str) -> Delivery:
        """What to send for ``raw_path`` (never an ``/api`` path: the caller keeps those JSON)."""
        try:
            path = RequestPath.parse(raw_path)
        except UnsafePath:
            return self._page(Outcome.NOT_FOUND)
        resolution = self._resolve(path)
        if resolution.outcome is not Outcome.FILE or resolution.relative is None:
            return self._page(resolution.outcome)
        file = self._files.find(resolution.relative)
        if file is None:  # removed between resolution and delivery
            return self._page(Outcome.NOT_FOUND)
        relative = resolution.relative
        html = policies.is_html(relative)
        headers = {"Cache-Control": policies.cache_control(relative),
                   **(policies.HTML_SECURITY_HEADERS if html else policies.SECURITY_HEADERS)}
        return Delivery(Outcome.FILE, file=file, media_type=policies.media_type(relative), headers=headers)

    def _resolve(self, path: RequestPath) -> Resolution:
        for resolver in self._resolvers:
            found = resolver.resolve(path, self._files)
            if found is not None:
                return found
        return Resolution.not_found()

    @staticmethod
    def _page(outcome: Outcome) -> Delivery:
        cache = "no-store" if outcome is Outcome.NOT_BUILT else policies.REVALIDATE
        return Delivery(outcome, headers={"Cache-Control": cache, **policies.HTML_SECURITY_HEADERS})
