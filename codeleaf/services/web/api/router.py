"""Browser routes: every GET/HEAD the API did not claim.

/, /workspace, /examportal, /meeting ...   the app shell, opened on that screen
/workspaceide/<page>, /<id>/submission, /meeting/<id>/<user>, /j/<room>   shell aliases
/about, /faq, /privacy, /terms, /contact, /guides/*   content pages (site-pages/)
/admin                                   the admin console page (admin.html)
/_b/<name>.<hash>.<ext>                  fingerprinted bundles, stylesheets and icons (optimized site)
/style.css, /js/**, /assets/**, /robots.txt ...   existing files under WEB_ROOT
anything else (not /api)                 the plain app shell (index.html)
/api/**                                  JSON 404, never the shell
"""

from __future__ import annotations

import hashlib
import os

from fastapi import APIRouter, Request, Response
from fastapi.responses import FileResponse, HTMLResponse

from codeleaf.common.errors import NotFound
from codeleaf.services.web.api.schemas import NOT_BUILT_PAGE, NOT_FOUND_PAGE
from codeleaf.services.web.application.service import Delivery, WebService
from codeleaf.services.web.domain.routes import Outcome


def build_router(service: WebService) -> APIRouter:
    router = APIRouter(include_in_schema=False)

    @router.api_route("/{full_path:path}", methods=["GET", "HEAD"])
    def serve(full_path: str, request: Request) -> Response:
        if _is_api(full_path):
            raise NotFound("Not found")
        delivery = service.deliver(full_path)
        if delivery.outcome is Outcome.FILE:
            return _file_response(request, delivery)
        if delivery.outcome is Outcome.SHELL:
            return HTMLResponse(delivery.body, headers=delivery.headers)
        if delivery.outcome is Outcome.BUILT:
            return _built_response(request, delivery)
        if delivery.outcome is Outcome.EMPTY:
            return Response(status_code=204, headers=delivery.headers)
        if delivery.outcome is Outcome.NOT_BUILT:
            return HTMLResponse(NOT_BUILT_PAGE, status_code=503, headers={**delivery.headers, "Retry-After": "60"})
        return HTMLResponse(NOT_FOUND_PAGE, status_code=404, headers=delivery.headers)

    return router


def _is_api(full_path: str) -> bool:
    return full_path.lstrip("/").split("/", 1)[0] == "api"


def _file_response(request: Request, delivery: Delivery) -> Response:
    stat = os.stat(delivery.file)
    etag = _etag(stat)
    if etag in _listed(request.headers.get("if-none-match", "")):
        return Response(status_code=304, headers={**delivery.headers, "ETag": etag})
    return FileResponse(delivery.file, media_type=delivery.media_type, headers=delivery.headers, stat_result=stat)


def _built_response(request: Request, delivery: Delivery) -> Response:
    """A fingerprinted file: its name already carries its hash, so the ETag is cheap and exact."""
    etag = f'"{hashlib.sha256(delivery.content).hexdigest()[:16]}"'
    headers = {**delivery.headers, "ETag": etag}
    if etag in _listed(request.headers.get("if-none-match", "")):
        return Response(status_code=304, headers=headers)
    return Response(delivery.content, media_type=delivery.media_type, headers=headers)


def _etag(stat: os.stat_result) -> str:
    """The same validator Starlette's FileResponse emits, so the two always agree."""
    base = f"{stat.st_mtime}-{stat.st_size}"
    return f'"{hashlib.md5(base.encode(), usedforsecurity=False).hexdigest()}"'


def _listed(header: str) -> set[str]:
    return {tag.strip().removeprefix("W/") for tag in header.split(",") if tag.strip()}
