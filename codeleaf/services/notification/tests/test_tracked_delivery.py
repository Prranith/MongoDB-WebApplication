"""TrackedDelivery: at-most-once event sends and forced requested sends, against the real Mongo log."""

from __future__ import annotations

import mongomock
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import UpstreamFailed
from codeleaf.contracts.notification import DeliveryFailed, EmailMessage
from codeleaf.services.notification.application.errors import NotificationSkipped
from codeleaf.services.notification.application.tracked_delivery import TrackedDelivery
from codeleaf.services.notification.domain.model import DeliveryState, NotificationKind
from codeleaf.services.notification.infrastructure.mongo_log import MongoNotificationLog

ROOM = "12345678901"
MESSAGE = EmailMessage(to=("mentor@example.com",), subject="s", text="t")


class Outbox:
    def __init__(self, *, fail: bool = False) -> None:
        self.sent: list[EmailMessage] = []
        self.fail = fail

    def send(self, message: EmailMessage) -> None:
        if self.fail:
            raise DeliveryFailed("smtp down")
        self.sent.append(message)


def delivery(outbox: Outbox) -> TrackedDelivery:
    collection = mongomock.MongoClient(tz_aware=True)["n"]["log"]
    return TrackedDelivery(mailer=outbox, log_store=MongoNotificationLog(collection), clock=FrozenClock())


def test_send_once_sends_a_kind_once_per_event_key() -> None:
    outbox = Outbox()
    sender = delivery(outbox)
    for _ in range(2):
        sender.send_once(ROOM, NotificationKind.STARTED, "k1", lambda: MESSAGE)
    sender.send_once(ROOM, NotificationKind.STARTED, "k2", lambda: MESSAGE)
    assert len(outbox.sent) == 2
    assert sender.statuses(ROOM)[NotificationKind.STARTED].state is DeliveryState.SENT
    assert sender.statuses(ROOM)[NotificationKind.RESULTS] is None


def test_send_once_records_failures_and_never_raises() -> None:
    sender = delivery(Outbox(fail=True))
    sender.send_once(ROOM, NotificationKind.RESULTS, "", lambda: MESSAGE)
    record = sender.statuses(ROOM)[NotificationKind.RESULTS]
    assert record.state is DeliveryState.FAILED and "smtp down" in record.error


def test_send_forced_resends_and_reports_the_masked_recipient() -> None:
    outbox = Outbox()
    sender = delivery(outbox)
    reports = [sender.send_forced(ROOM, NotificationKind.DETAILS, f"manual:{i}", lambda: MESSAGE) for i in range(2)]
    assert len(outbox.sent) == 2 and reports[0].to != "mentor@example.com" and "@" in reports[0].to


def test_send_forced_raises_on_delivery_failure_and_reraises_skips() -> None:
    sender = delivery(Outbox(fail=True))
    with pytest.raises(UpstreamFailed):
        sender.send_forced(ROOM, NotificationKind.DETAILS, "manual:1", lambda: MESSAGE)

    def unknown() -> EmailMessage:
        raise NotificationSkipped("mentor email unknown")

    with pytest.raises(NotificationSkipped):
        sender.send_forced(ROOM, NotificationKind.SCHEDULED, "manual:2", unknown)
    assert sender.statuses(ROOM)[NotificationKind.SCHEDULED].error == "mentor email unknown"
