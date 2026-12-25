"""Image type detection from magic bytes. The client's content type is never trusted.

Each accepted format is an :class:`ImageSignature` strategy; supporting a new
raster format means adding one to :data:`SIGNATURES`. SVG (can carry script)
and video are deliberately absent.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

#: Bytes needed to recognise every supported format.
SNIFF_BYTES = 16


@dataclass(frozen=True)
class ImageSignature:
    mime_type: str
    matches: Callable[[bytes], bool]


SIGNATURES: tuple[ImageSignature, ...] = (
    ImageSignature("image/png", lambda head: head.startswith(b"\x89PNG\r\n\x1a\n")),
    ImageSignature("image/jpeg", lambda head: head.startswith(b"\xff\xd8\xff")),
    ImageSignature("image/gif", lambda head: head[:6] in (b"GIF87a", b"GIF89a")),
    ImageSignature("image/webp", lambda head: head[:4] == b"RIFF" and head[8:12] == b"WEBP"),
)

ALLOWED_MIME_TYPES: frozenset[str] = frozenset(signature.mime_type for signature in SIGNATURES)


def sniff(head: bytes, signatures: tuple[ImageSignature, ...] = SIGNATURES) -> str | None:
    """The MIME type of the image starting with ``head``, or None if unsupported."""
    for signature in signatures:
        if signature.matches(head):
            return signature.mime_type
    return None
