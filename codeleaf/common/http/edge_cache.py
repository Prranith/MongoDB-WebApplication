"""Shared caching of public, user-independent GET responses at the CDN.

Some reads return the same body for every visitor: the bundled practice
datasets, the query snippets, the colleges list. Marking them cacheable lets
the CDN in front of the app (Vercel's, or any that honours ``s-maxage``)
answer repeats itself, without starting the function, for as long as the rule
allows. Each service declares its own rules (:meth:`ServiceModule.edge_cache`);
this middleware applies them.

A rule only ever applies to a successful (200) GET or HEAD whose response
sets no cookie and no ``Cache-Control`` of its own, so an error, a rate-limit
answer or anything tied to a session is never shared. Only list paths that
read public data and do not depend on the caller.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

#: Data bundled with the deployment (practice datasets, snippets): it changes only with a new
#: deployment, which starts with an empty CDN cache. Browsers keep it for five minutes.
BUNDLED_DATA = "public, max-age=300, s-maxage=86400, stale-while-revalidate=86400"
#: Public data that changes slowly (the colleges list): shared for five minutes, like the server's own cache.
SLOW_CHANGING = "public, max-age=0, s-maxage=300, stale-while-revalidate=60"
#: Public data an administrator changes live (platform status): shared for seconds, so many visitors
#: polling it cost one request while a change still shows quickly.
LIVE_STATUS = "public, max-age=0, s-maxage=15, stale-while-revalidate=30"

_CACHEABLE_METHODS = frozenset({"GET", "HEAD"})


@dataclass(frozen=True)
class EdgeCacheRule:
    """GET/HEAD requests whose path fully matches ``path`` (a regular expression) get ``cache_control``."""

    path: str
    cache_control: str
    _pattern: re.Pattern[str] = field(init=False, repr=False, compare=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "_pattern", re.compile(self.path))

    def matches(self, path: str) -> bool:
        return self._pattern.fullmatch(path) is not None


class EdgeCacheMiddleware:
    def __init__(self, app: ASGIApp, *, rules: Iterable[EdgeCacheRule]) -> None:
        self.app = app
        self._rules = tuple(rules)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] not in _CACHEABLE_METHODS:
            await self.app(scope, receive, send)
            return
        rule = next((rule for rule in self._rules if rule.matches(scope["path"])), None)
        if rule is None:
            await self.app(scope, receive, send)
            return

        async def marked(message: Message) -> None:
            if message["type"] == "http.response.start" and message["status"] == 200:
                headers = MutableHeaders(scope=message)
                if "set-cookie" not in headers and "cache-control" not in headers:
                    headers["Cache-Control"] = rule.cache_control
            await send(message)

        await self.app(scope, receive, marked)
