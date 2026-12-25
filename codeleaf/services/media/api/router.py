"""Media HTTP API (signed in; access per scope is decided by the scope's policy).

POST   /api/v1/media                                   single-request upload (multipart, <= 2 MB)
POST   /api/v1/media/uploads                           start a chunked upload
PUT    /api/v1/media/uploads/{uploadId}/chunks/{seq}   one raw chunk (<= 2 MB)
POST   /api/v1/media/uploads/{uploadId}/complete       assemble the chunks into an item
DELETE /api/v1/media/uploads/{uploadId}                abandon a chunked upload
GET    /api/v1/media/{mediaId}                         the image bytes
DELETE /api/v1/media/{mediaId}                         remove an image (idempotent)
"""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Path, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from codeleaf.common.errors import PayloadTooLarge
from codeleaf.common.http.deps import rate_limited
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import Principal, require_user
from codeleaf.services.media.api.schemas import (
    ChunkOut,
    CompleteUploadIn,
    MediaRefOut,
    StartUploadIn,
    UploadSessionOut,
)
from codeleaf.services.media.application.library import MediaDownload, MediaLibraryService
from codeleaf.services.media.application.uploads import ChunkedUploads, DirectUploads
from codeleaf.services.media.domain.model import MB, Scope, UploadLimits

UPLOAD_RULE = "media.upload"


def build_router(direct: DirectUploads, chunked: ChunkedUploads, library: MediaLibraryService,
                 limits: UploadLimits, limiter: RateLimitGate) -> APIRouter:
    """Compose the media routes: uploads (direct and chunked), then reading and removing items."""
    router = APIRouter(prefix="/api/v1/media", tags=["media"])
    throttle = Depends(rate_limited(limiter, UPLOAD_RULE))
    _add_direct_upload_routes(router, direct, limits, throttle)
    _add_chunked_upload_routes(router, chunked, limits, throttle)
    _add_library_routes(router, library)
    return router


def _add_direct_upload_routes(router: APIRouter, direct: DirectUploads, limits: UploadLimits, throttle: Any) -> None:
    @router.post("", status_code=201, response_model=MediaRefOut, dependencies=[throttle])
    def upload(scope_kind: str = Form(alias="scopeKind"), scope_id: str = Form(alias="scopeId"),
               file: UploadFile = File(...), principal: Principal = Depends(require_user)) -> MediaRefOut:
        data = file.file.read(limits.chunk_bytes + 1)
        item = direct.upload(principal, Scope.parse(scope_kind, scope_id), file.filename, data)
        return MediaRefOut.of(item.ref())


def _add_chunked_upload_routes(router: APIRouter, chunked: ChunkedUploads, limits: UploadLimits,
                               throttle: Any) -> None:
    @router.post("/uploads", status_code=201, response_model=UploadSessionOut, dependencies=[throttle])
    def start_upload(body: StartUploadIn, principal: Principal = Depends(require_user)) -> UploadSessionOut:
        session = chunked.start(principal, Scope.parse(body.scope_kind, body.scope_id), body.filename,
                                body.content_type, body.size, upload_id=body.upload_id)
        return UploadSessionOut.of(session, limits)

    @router.put("/uploads/{upload_id}/chunks/{seq}", response_model=ChunkOut)
    async def put_chunk(request: Request, upload_id: str, seq: int = Path(ge=0, le=10_000),
                        principal: Principal = Depends(require_user)) -> ChunkOut:
        data = await _read_body(request, limits.chunk_bytes)
        size = await run_in_threadpool(chunked.put_chunk, principal, upload_id, seq, data)
        return ChunkOut(seq=seq, size=size)

    @router.post("/uploads/{upload_id}/complete", status_code=201, response_model=MediaRefOut)
    def complete_upload(upload_id: str, body: CompleteUploadIn,
                        principal: Principal = Depends(require_user)) -> MediaRefOut:
        return MediaRefOut.of(chunked.complete(principal, upload_id, body.total_chunks).ref())

    @router.delete("/uploads/{upload_id}", status_code=204)
    def abort_upload(upload_id: str, principal: Principal = Depends(require_user)) -> Response:
        chunked.abort(principal, upload_id)
        return Response(status_code=204)


def _add_library_routes(router: APIRouter, library: MediaLibraryService) -> None:
    @router.get("/{media_id}", response_class=StreamingResponse,
                responses={200: {"content": {"image/png": {}, "image/jpeg": {}, "image/gif": {}, "image/webp": {}}}})
    def download(media_id: str, request: Request, principal: Principal = Depends(require_user)) -> Response:
        return _image_response(library.download(principal, media_id), request.headers.get("if-none-match"))

    @router.delete("/{media_id}", status_code=204)
    def delete(media_id: str, principal: Principal = Depends(require_user)) -> Response:
        library.delete(principal, media_id)
        return Response(status_code=204)


def _image_response(found: MediaDownload, if_none_match: str | None) -> Response:
    """The image bytes with private caching; 304 when the client's ETag still matches."""
    item = found.item
    etag = f'"{item.sha256}"'
    headers = {"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "ETag": etag}
    if if_none_match == etag:
        close = getattr(found.content, "close", None)
        if close is not None:
            close()  # release the GridFS cursor we will not read
        return Response(status_code=304, headers=headers)
    headers["Content-Length"] = str(item.size)
    headers["Content-Disposition"] = f"inline; filename*=UTF-8''{quote(item.name)}"
    return StreamingResponse(found.content, media_type=item.mime_type, headers=headers)


async def _read_body(request: Request, limit: int) -> bytes:
    too_large = PayloadTooLarge(f"Chunks must be {limit // MB} MB or smaller")
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise too_large
    body = bytearray()
    async for piece in request.stream():
        body.extend(piece)
        if len(body) > limit:
            raise too_large
    return bytes(body)
