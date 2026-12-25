"""Removing exams: the mentor's discard, the operator's purge, and account deletion."""

from __future__ import annotations

from codeleaf.common.events import EventBus
from codeleaf.common.logging import get_logger
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ExamPurged
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.ports import ExamCatalog, ParticipantAccounts, RoomDataStore
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.domain.lifecycle import Operation

log = get_logger(__name__)
#: Hosted exams purged when their mentor's account is deleted.
MAX_PURGED_PER_ACCOUNT = 1000


class ExamRemoval:
    """Deletes everything a room owns and announces it (``ExamPurged``)."""

    def __init__(self, access: ExamAccess, room_data: RoomDataStore, catalog: ExamCatalog,
                 accounts: ParticipantAccounts, retention: RetentionKeeper, events: EventBus) -> None:
        self._access = access
        self._room_data = room_data
        self._catalog = catalog
        self._accounts = accounts
        self._retention = retention
        self._events = events

    def discard(self, room_id: str, principal: Principal, *, force: bool = False) -> None:
        """Delete an exam: only before it starts, unless ``force`` (purge in any state)."""
        exam = self._access.as_mentor(room_id, principal)
        if not force:
            exam.require(Operation.DISCARD)
        self.purge(exam.room_id)

    def purge(self, room_id: str) -> None:
        self._room_data.delete_room(room_id)
        self._retention.forget(room_id)
        self._events.publish(ExamPurged(room_id=room_id))
        log.info("exam_purged", room_id=room_id)

    def on_user_deleted(self, user_id: str) -> None:
        """Purge the exams the account hosts and unlink it from the exams it joined."""
        for exam in self._catalog.hosted_by(user_id, limit=MAX_PURGED_PER_ACCOUNT):
            self.purge(exam.room_id)
        self._accounts.unlink_account(user_id)
