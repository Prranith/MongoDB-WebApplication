from __future__ import annotations

from pydantic import Field

from codeleaf.common.clock import iso
from codeleaf.common.http.schema import ApiModel
from codeleaf.services.notification.application.tracked_delivery import SendReport
from codeleaf.services.notification.domain.model import DeliveryRecord, NotificationKind


class DetailsRequestIn(ApiModel):
    tz_offset_minutes: int = Field(default=0, ge=-840, le=840)
    tz_label: str = Field(default="", max_length=12)


class DeliveryOut(ApiModel):
    state: str
    sent_at: str | None
    error: str | None

    @classmethod
    def of(cls, record: DeliveryRecord | None) -> DeliveryOut | None:
        if record is None:
            return None
        return cls(state=record.state.value, sent_at=iso(record.sent_at), error=record.error or None)


class ExamNotificationsOut(ApiModel):
    room_id: str
    scheduled: DeliveryOut | None
    started: DeliveryOut | None
    details: DeliveryOut | None
    results: DeliveryOut | None

    @classmethod
    def of(cls, room_id: str, records: dict[NotificationKind, DeliveryRecord | None]) -> ExamNotificationsOut:
        return cls(room_id=room_id, **{kind.value: DeliveryOut.of(records.get(kind)) for kind in NotificationKind})


class DetailsSentOut(ApiModel):
    kind: str
    sent_at: str | None
    to: str

    @classmethod
    def of(cls, report: SendReport) -> DetailsSentOut:
        return cls(kind=report.kind.value, sent_at=iso(report.record.sent_at), to=report.to)
