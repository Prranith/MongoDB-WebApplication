"""Maps exceptions to the error body of the API the request went to.

``/api/v1``: ``{"error": {"code": "NOT_FOUND", "message": "...", "details": {...}}}``;
classic ``/api``: ``{"error": "...", "code": "NOT_FOUND"}`` (see :mod:`.envelope`).
"""

from __future__ import annotations

import math

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from codeleaf.common.errors import AppError, RateLimited
from codeleaf.common.http.envelope import error_body_for, internal_error_body
from codeleaf.common.logging import get_logger

log = get_logger(__name__)


def error_response(error: AppError, path: str = "") -> JSONResponse:
    headers = {}
    if isinstance(error, RateLimited):
        headers["Retry-After"] = str(max(1, math.ceil(round(error.retry_after, 2))))
    wire = error.to_dict()
    body = error_body_for(path, wire["code"], wire["message"], wire.get("details"))
    return JSONResponse(body, status_code=error.status, headers=headers)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError) -> JSONResponse:
        return error_response(exc, request.url.path)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        fields = [{"field": ".".join(str(p) for p in err["loc"][1:]) or str(err["loc"][0]), "message": err["msg"]}
                  for err in exc.errors()]
        message = fields[0]["message"] if len(fields) == 1 else "The request is invalid"
        return JSONResponse(error_body_for(request.url.path, "VALIDATION_FAILED", message, {"fields": fields}),
                            status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}.get(exc.status_code, "HTTP_ERROR")
        return JSONResponse(error_body_for(request.url.path, code, str(exc.detail)), status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled_error", path=request.url.path)
        return JSONResponse(internal_error_body(request.url.path), status_code=500)
