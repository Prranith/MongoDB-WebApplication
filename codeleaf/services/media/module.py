"""Wires the media service into the platform.

Provides: MediaScopes (owners register a MediaAccessPolicy per scope kind), MediaLibrary.
Listens:  ExamPurged (delete the "exam" scope's media).
"""

from __future__ import annotations

from datetime import timedelta

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.events import ExamPurged
from codeleaf.contracts.media import MediaLibrary, MediaScopes
from codeleaf.services.media.api.router import UPLOAD_RULE, build_router
from codeleaf.services.media.application.library import MediaLibraryService
from codeleaf.services.media.application.policies import PolicyRegistry
from codeleaf.services.media.application.ports import BlobStore
from codeleaf.services.media.application.retention import RetentionSweeper
from codeleaf.services.media.application.uploads import ChunkedUploads, DirectUploads
from codeleaf.services.media.application.writer import MediaWriter
from codeleaf.services.media.config import MediaConfig
from codeleaf.services.media.domain.model import UploadLimits
from codeleaf.services.media.infrastructure.blob_store import DocumentBlobStore, GridFsBlobStore
from codeleaf.services.media.infrastructure.mongo_items import MongoMediaItemRepository
from codeleaf.services.media.infrastructure.mongo_uploads import MongoChunkStore, MongoUploadSessionRepository


class Module(ServiceModule):
    name = "media"
    provides = (MediaScopes, MediaLibrary)

    def __init__(self) -> None:
        self._limits = UploadLimits()
        self._direct: DirectUploads | None = None
        self._chunked: ChunkedUploads | None = None
        self._library: MediaLibraryService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = MediaConfig.from_env(ctx.env)
        db = ctx.mongo.database(config.database)
        blobs = _blob_store(ctx, db)
        items = MongoMediaItemRepository(db)
        policies = PolicyRegistry()
        writer = MediaWriter(blobs, items, ctx.clock, limits=self._limits,
                             retention=timedelta(days=config.retention_days))
        sweeper = RetentionSweeper(blobs, items, ctx.clock, interval_seconds=config.sweep_interval_seconds)

        self._direct = DirectUploads(policies, writer, sweeper, limits=self._limits)
        self._chunked = ChunkedUploads(policies, MongoUploadSessionRepository(db), MongoChunkStore(db), writer,
                                       sweeper, ctx.clock, limits=self._limits)
        self._library = MediaLibraryService(policies, items, blobs, ctx.clock,
                                            on_scope_deleted=self._chunked.discard_scope)
        ctx.container.provide(MediaScopes, policies)
        ctx.container.provide(MediaLibrary, self._library)
        ctx.rate_limiter.define(UPLOAD_RULE, RateRule(burst=20, every=3, description="Media uploads started"))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._direct, self._chunked, self._library, self._limits, ctx.rate_limiter)]

    def start(self, ctx: ServiceContext) -> None:
        ctx.events.subscribe(ExamPurged, self._library.on_exam_purged)


def _blob_store(ctx: ServiceContext, db) -> BlobStore:
    """GridFS driver on a real cluster; the same layout written directly on the in-memory database."""
    if ctx.mongo.is_memory:
        return DocumentBlobStore(db, ctx.clock)
    return GridFsBlobStore(db)
