"""Hands the app the URL the browser asked for when Vercel routes a request to the function.

``vercel.json`` serves static files first (``{"handle": "filesystem"}``) and
sends everything else to the function. A route that comes after the
filesystem step reaches the function under its destination path
(``/api/index.py``), not the requested one, so the catch-all route carries the
requested path in a query parameter (:data:`ORIGINAL_PATH_PARAM`, written by
``codeleaf/services/web/domain/cdn.py``). This middleware restores it before
any route sees the request. A request that does not name the entry file is
left alone, so local runs and tests behave the same.
"""

from __future__ import annotations

from urllib.parse import parse_qsl, quote

from starlette.types import ASGIApp, Receive, Scope, Send

from codeleaf.services.web.domain.cdn import ORIGINAL_PATH_PARAM
#: The paths the function is addressed by after the filesystem step.
ENTRY_PATHS = frozenset({"/api/index.py", "/api/index"})


class OriginalPathMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket") and scope["path"] in ENTRY_PATHS:
            scope = restore(scope)
        await self.app(scope, receive, send)


def restore(scope: Scope) -> Scope:
    """``scope`` with the requested path back in place and the carrier parameter removed."""
    pieces = scope.get("query_string", b"").decode("latin-1").split("&")
    carriers = [piece for piece in pieces if piece.split("=", 1)[0] == ORIGINAL_PATH_PARAM]
    if not carriers:
        return scope
    value = parse_qsl(carriers[-1], keep_blank_values=True)[0][1]
    path = "/" + value.lstrip("/")
    rest = "&".join(piece for piece in pieces if piece and piece not in carriers)  # the browser's own query, as sent
    return {**scope, "path": path, "raw_path": quote(path, safe="/:@!$&'()*+,;=-._~").encode("latin-1"),
            "query_string": rest.encode("latin-1")}
