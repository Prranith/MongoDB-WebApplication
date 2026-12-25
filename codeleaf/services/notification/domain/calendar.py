"""Calendar invites for exams: a Google Calendar link and an iCalendar (.ics) file.

:class:`CalendarInvite` is an immutable Value Object; both renderings are pure
functions of its fields (and, for the .ics stamp, the current time).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from urllib.parse import urlencode

from codeleaf.services.notification.domain.time_format import utc_stamp

GOOGLE_CALENDAR = "https://calendar.google.com/calendar/render?"


@dataclass(frozen=True)
class CalendarInvite:
    title: str
    details: str
    start: datetime
    end: datetime
    url: str
    uid: str

    def google_url(self) -> str:
        """A "create event" link with the invite pre-filled."""
        return GOOGLE_CALENDAR + urlencode({
            "action": "TEMPLATE", "text": self.title, "dates": f"{utc_stamp(self.start)}/{utc_stamp(self.end)}",
            "details": self.details, "location": self.url or "CodeLeaf"})

    def ics(self, now: datetime) -> str:
        """An RFC 5545 calendar with one event and a 15-minute reminder, CRLF-terminated."""
        lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CodeLeaf//Exams//EN", "METHOD:PUBLISH", "BEGIN:VEVENT",
                 f"UID:{self.uid}", f"DTSTAMP:{utc_stamp(now)}",
                 f"DTSTART:{utc_stamp(self.start)}", f"DTEND:{utc_stamp(self.end)}", "SUMMARY:" + _escape(self.title),
                 "DESCRIPTION:" + _escape(self.details)]
        if self.url:
            lines.append(f"URL:{self.url}")
        lines += ["BEGIN:VALARM", "TRIGGER:-PT15M", "ACTION:DISPLAY", "DESCRIPTION:Exam starts in 15 minutes",
                  "END:VALARM", "END:VEVENT", "END:VCALENDAR", ""]
        return "\r\n".join(lines)


def _escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")
