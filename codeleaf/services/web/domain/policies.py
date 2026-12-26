"""Caching, media types and security headers for static responses."""

from __future__ import annotations

import mimetypes
from pathlib import PurePosixPath
from types import MappingProxyType

from codeleaf.services.web.domain.optimize import BUILT_DIR

IMMUTABLE = "public, max-age=31536000, immutable"
SHORT = "public, max-age=300"
REVALIDATE = "no-cache"
DEFAULT = "public, max-age=3600"

#: Explicit types: the OS registry (notably on Windows) can map .js to text/plain.
_MEDIA_TYPES = MappingProxyType({
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
})

#: Extensions that name static files: a missing one is a 404, never the SPA shell.
STATIC_EXTENSIONS = frozenset(_MEDIA_TYPES) - {".html"}

SECURITY_HEADERS = MappingProxyType({"X-Content-Type-Options": "nosniff"})
HTML_SECURITY_HEADERS = MappingProxyType({
    **SECURITY_HEADERS,
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "SAMEORIGIN",
})


def cache_control(relative: PurePosixPath) -> str:
    """Fingerprinted files (``_b/``) and assets are immutable; code briefly cached; HTML always revalidated."""
    suffix = relative.suffix.lower()
    if suffix == ".html":
        return REVALIDATE
    if relative.parts and relative.parts[0] in ("assets", BUILT_DIR):
        return IMMUTABLE
    if suffix in {".js", ".mjs", ".css"}:
        return SHORT
    return DEFAULT


def media_type(relative: PurePosixPath) -> str:
    suffix = relative.suffix.lower()
    if suffix in _MEDIA_TYPES:
        return _MEDIA_TYPES[suffix]
    guessed, _ = mimetypes.guess_type(relative.name)
    return guessed or "application/octet-stream"


def is_html(relative: PurePosixPath) -> bool:
    return relative.suffix.lower() == ".html"
