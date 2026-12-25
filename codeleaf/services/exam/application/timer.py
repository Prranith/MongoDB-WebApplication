"""Booking and handling the wake-up calls that close timed exams on time.

* :meth:`ExamTimer.sync` books one call for the exam's deadline (end + grace).
  It is safe to call after any change: an identical booking is not sent twice.
  Deadlines more than 6 days away are booked in hops; each early hop books the
  next one.
* :meth:`TimerWebhook.handle` processes a call. A call whose deadline no longer
  matches the exam (time limit or schedule changed, ended by hand, purged) does
  nothing, so stale messages are harmless.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.contracts.room_ids import normalize
from codeleaf.services.exam.application.ports import ExamReader, TimerBookings, TimerScheduler
from codeleaf.services.exam.domain.exam import MAX_HOP_SECONDS, Exam, TimerBooking
from codeleaf.services.exam.domain.lifecycle import ExamStatus

log = get_logger(__name__)
_EARLY_TOLERANCE_SECONDS = 5


class ExamTimer:
    """Books the wake-up call for an exam's deadline."""

    def __init__(self, bookings: TimerBookings, scheduler: TimerScheduler, clock: Clock) -> None:
        self._bookings = bookings
        self._scheduler = scheduler
        self._clock = clock

    def sync(self, exam: Exam) -> dict[str, Any]:
        """Book (or re-book) the wake-up for the exam's deadline. Never raises."""
        if not self._scheduler.configured:
            return {"armed": False, "reason": "not_configured"}
        deadline = exam.deadline()
        if deadline is None:
            return {"armed": False, "reason": "nothing_to_book"}
        now = int(self._clock.timestamp())
        if exam.timer and exam.timer.deadline == deadline and exam.timer.hop_at > now:
            return {"armed": True, "reason": "already_booked", "deadline": deadline}
        hop_at = min(deadline, now + MAX_HOP_SECONDS)
        try:
            message_id = self._scheduler.publish(exam.room_id, deadline, max(0, hop_at - now))
        except Exception:  # noqa: BLE001 - best effort: the next read still ends the exam
            log.warning("exam_timer_book_failed", room_id=exam.room_id, exc_info=True)
            return {"armed": False, "reason": "error"}
        self._bookings.set_timer(exam.room_id, TimerBooking(deadline, hop_at, message_id))
        log.info("exam_timer_booked", room_id=exam.room_id, deadline=deadline, hop_at=hop_at)
        return {"armed": True, "deadline": deadline, "hopAt": hop_at}


class TimerWebhook:
    """Handles a booked wake-up call (stale calls do nothing)."""

    def __init__(self, exams: ExamReader, timer: ExamTimer, refresh, clock: Clock) -> None:
        """``refresh(room_id) -> Exam`` applies due lifecycle transitions (auto start / timer end)."""
        self._exams = exams
        self._timer = timer
        self._refresh = refresh
        self._clock = clock

    def handle(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        room_id = normalize(str(payload.get("roomId") or ""))
        try:
            booked = int(payload.get("deadline") or 0)
        except (TypeError, ValueError):
            booked = 0
        if not room_id or not booked:
            return {"action": "ignored", "reason": "bad_payload"}
        exam = self._exams.get(room_id)
        if exam is None:
            return {"action": "ignored", "reason": "room_gone"}
        if exam.status is ExamStatus.ENDED:
            return {"action": "ignored", "reason": "already_ended"}
        if exam.deadline() != booked:
            return {"action": "ignored", "reason": "stale"}
        if self._clock.timestamp() < booked - _EARLY_TOLERANCE_SECONDS:
            return {"action": "relayed", **self._timer.sync(replace(exam, timer=None))}
        exam = self._refresh(room_id)
        if exam.status is ExamStatus.ENDED:
            return {"action": "ended", "endedAt": int(exam.ended_at.timestamp()) if exam.ended_at else None}
        return {"action": "ignored", "reason": "not_due"}
