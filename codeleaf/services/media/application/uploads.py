"""Upload use cases: single-request uploads and chunked upload sessions.

Chunked uploads exist because the serverless host rejects request bodies
above ~4.5 MB: the browser sends 2 MB chunks, then asks to complete. A failed
completion keeps the chunks, so it can be retried without re-uploading.
"""

from __future__ import annotations

from datetime import timedelta

from codeleaf.common.clock import Clock
from codeleaf.common.errors import NotFound, PayloadTooLarge, ValidationFailed
from codeleaf.common.ids import new_id
from codeleaf.common.security import Principal
from codeleaf.services.media.application.policies import PolicyRegistry
from codeleaf.services.media.application.ports import ChunkStore, UploadSessionRepository
from codeleaf.services.media.application.retention import RetentionSweeper
from codeleaf.services.media.application.writer import UNSUPPORTED_TYPE, MediaWriter
from codeleaf.services.media.domain.formats import ALLOWED_MIME_TYPES, SNIFF_BYTES, sniff
from codeleaf.services.media.domain.model import MB, MediaItem, Scope, UploadLimits, UploadSession, safe_filename


class DirectUploads:
    def __init__(self, policies: PolicyRegistry, writer: MediaWriter, sweeper: RetentionSweeper, *,
                 limits: UploadLimits) -> None:
        self._policies = policies
        self._writer = writer
        self._sweeper = sweeper
        self._limits = limits

    def upload(self, principal: Principal, scope: Scope, filename: str | None, data: bytes) -> MediaItem:
        self._policies.ensure_can_upload(principal, scope)
        if len(data) > self._limits.chunk_bytes:
            raise PayloadTooLarge(f"Single uploads must be {self._limits.chunk_bytes // MB} MB or smaller; "
                                  "use a chunked upload for larger images")
        item = self._writer.write(scope, safe_filename(filename), principal.user_id, [data])
        self._sweeper.maybe_sweep()
        return item


class ChunkedUploads:
    def __init__(self, policies: PolicyRegistry, sessions: UploadSessionRepository, chunks: ChunkStore,
                 writer: MediaWriter, sweeper: RetentionSweeper, clock: Clock, *, limits: UploadLimits,
                 session_ttl: timedelta = timedelta(hours=1)) -> None:
        self._policies = policies
        self._sessions = sessions
        self._chunks = chunks
        self._writer = writer
        self._sweeper = sweeper
        self._clock = clock
        self._limits = limits
        self._ttl = session_ttl

    def start(self, principal: Principal, scope: Scope, filename: str | None, content_type: str,
              size: int | None, *, upload_id: str | None = None) -> UploadSession:
        """Open a session. ``size`` may be left out (any total up to the limit then completes);
        a client-chosen ``upload_id`` makes the start idempotent: the caller's live session with
        that id is returned as it is."""
        self._policies.ensure_can_upload(principal, scope)
        if upload_id:
            existing = self._sessions.get(upload_id)
            if existing is not None:
                if (existing.created_by != principal.user_id or existing.scope != scope
                        or not existing.is_live(self._clock.now())):
                    raise NotFound("Upload not found")
                return existing
        if (content_type or "").strip().lower() not in ALLOWED_MIME_TYPES:
            raise ValidationFailed(UNSUPPORTED_TYPE)  # early hint only; the bytes decide
        if size is not None and size <= 0:
            raise ValidationFailed("The file is empty")
        if size is not None and size > self._limits.max_item_bytes:
            raise PayloadTooLarge(f"Images must be {self._limits.max_item_bytes // MB} MB or smaller")
        session = UploadSession(id=upload_id or new_id(), scope=scope, filename=safe_filename(filename),
                                declared_size=self._limits.max_item_bytes if size is None else size,
                                declared_type=content_type.strip().lower(), created_by=principal.user_id,
                                expire_at=self._clock.now() + self._ttl, open_size=size is None)
        self._sessions.create(session)
        return session

    def put_chunk(self, principal: Principal, upload_id: str, seq: int, data: bytes) -> int:
        session = self._own_session(principal, upload_id)
        if not data:
            raise ValidationFailed("The chunk is empty")
        if len(data) > self._limits.chunk_bytes:
            raise PayloadTooLarge(f"Chunks must be {self._limits.chunk_bytes // MB} MB or smaller")
        if not 0 <= seq < self._limits.max_chunks(session.declared_size):
            raise ValidationFailed("The chunk number is out of range")
        if session.bytes_received(excluding=seq) + len(data) > session.declared_size:
            raise ValidationFailed("The upload is larger than its declared size")
        if seq == 0 and sniff(data[:SNIFF_BYTES]) is None:
            raise ValidationFailed(UNSUPPORTED_TYPE)
        self._chunks.put(upload_id, seq, data, expire_at=session.expire_at)
        self._sessions.record_chunk(upload_id, seq, len(data))
        return len(data)

    def complete(self, principal: Principal, upload_id: str, total_chunks: int) -> MediaItem:
        session = self._own_session(principal, upload_id)
        self._policies.ensure_can_upload(principal, session.scope)
        if session.missing_for(total_chunks):
            raise ValidationFailed(f"Upload incomplete: received {len(session.chunks)} of {total_chunks} chunks")
        if not session.size_matches():
            raise ValidationFailed("The upload does not match its declared size")
        item = self._writer.write(session.scope, session.filename, principal.user_id,
                                  self._chunks.read(upload_id))
        # Only now are the chunks dropped; a failed write above keeps them for a retry.
        self._discard([upload_id])
        self._sweeper.maybe_sweep()
        return item

    def abort(self, principal: Principal, upload_id: str) -> None:
        session = self._sessions.get(upload_id)
        if session is None:
            return  # already finished, aborted or expired: idempotent
        if session.created_by != principal.user_id:
            raise NotFound("Upload not found")
        self._discard([upload_id])

    def discard_scope(self, scope: Scope) -> None:
        self._discard(self._sessions.ids_in_scope(scope))

    def _own_session(self, principal: Principal, upload_id: str) -> UploadSession:
        session = self._sessions.get(upload_id)
        # Someone else's session looks exactly like a missing one.
        if session is None or session.created_by != principal.user_id or not session.is_live(self._clock.now()):
            raise NotFound("Upload not found")
        return session

    def _discard(self, upload_ids: list[str]) -> None:
        if upload_ids:
            self._chunks.delete(upload_ids)
            self._sessions.delete(upload_ids)
