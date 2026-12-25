from __future__ import annotations

from pydantic import Field

from codeleaf.common.clock import iso
from codeleaf.common.http.schema import ApiModel
from codeleaf.contracts.media import MediaRef
from codeleaf.services.media.domain.model import UploadLimits, UploadSession


class MediaRefOut(ApiModel):
    id: str
    url: str
    mime_type: str
    name: str
    size: int
    scope_kind: str
    scope_id: str

    @classmethod
    def of(cls, ref: MediaRef) -> "MediaRefOut":
        return cls(id=ref.id, url=ref.url, mime_type=ref.mime_type, name=ref.name, size=ref.size,
                   scope_kind=ref.scope_kind, scope_id=ref.scope_id)


class StartUploadIn(ApiModel):
    scope_kind: str = Field(max_length=32)
    scope_id: str = Field(max_length=128)
    filename: str = Field(default="", max_length=500)
    content_type: str = Field(max_length=100)
    size: int | None = Field(None, ge=1, description="Total bytes; leave out when not known yet")
    upload_id: str | None = Field(None, pattern="^[0-9a-f]{32}$",
                                  description="Client-chosen id: starting again returns the same session")


class UploadSessionOut(ApiModel):
    upload_id: str
    chunk_size: int
    max_bytes: int
    expires_at: str

    @classmethod
    def of(cls, session: UploadSession, limits: UploadLimits) -> "UploadSessionOut":
        return cls(upload_id=session.id, chunk_size=limits.chunk_bytes, max_bytes=limits.max_item_bytes,
                   expires_at=iso(session.expire_at) or "")


class ChunkOut(ApiModel):
    seq: int
    size: int


class CompleteUploadIn(ApiModel):
    total_chunks: int = Field(ge=1, le=1000)
