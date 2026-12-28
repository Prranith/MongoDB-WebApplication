"""Hands the app the URL the browser asked for when Vercel routes a request to the function.

``vercel.json`` serves static files first (``{"handle": "filesystem"}``) and
sends everything else to the function. A route that comes after the
filesystem step reaches the function under its destination path
(``/api/index.py``), not the requested one, so the catch-all route carries the
requested path in a query parameter (:data:`ORIGINAL_PATH_PARAM`, written by
``codeleaf/services/web/domain/cdn.py``). This middleware restores it before
any route sees the request. A request that does not name the entry file is
left alone, so local runs and tests behave the same.

A backend project of the split deployment (``deploy/<project>/vercel.json``)
routes every request to the function first, and there the function is handed
the requested path with the carrier added to its query. The carrier is then
only removed, so the app always sees the browser's own query.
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
        if scope["type"] in ("http", "websocket") and _CARRIER in scope.get("query_string", b""):
            scope = restore(scope)
        await self.app(scope, receive, send)


_CARRIER = ORIGINAL_PATH_PARAM.encode("latin-1")


def restore(scope: Scope) -> Scope:
    """``scope`` without the carrier parameter and, when the function was addressed by its
    entry file, with the requested path back in place."""
    pieces = scope.get("query_string", b"").decode("latin-1").split("&")
    carriers = [piece for piece in pieces if piece.split("=", 1)[0] == ORIGINAL_PATH_PARAM]
    if not carriers:
        return scope
    rest = "&".join(piece for piece in pieces if piece and piece not in carriers)  # the browser's own query, as sent
    restored = {**scope, "query_string": rest.encode("latin-1")}
    if scope["path"] in ENTRY_PATHS:
        value = parse_qsl(carriers[-1], keep_blank_values=True)[0][1]
        path = "/" + value.lstrip("/")
        restored.update(path=path, raw_path=quote(path, safe="/:@!$&'()*+,;=-._~").encode("latin-1"))
    return restored
