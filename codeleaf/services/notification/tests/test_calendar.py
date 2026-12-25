"""CalendarInvite: the Google Calendar link and the .ics file."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

from codeleaf.services.notification.domain.calendar import CalendarInvite

START = datetime(2026, 3, 2, 4, 0, tzinfo=UTC)
NOW = datetime(2026, 3, 1, 10, 0, tzinfo=UTC)


def _invite(url: str = "https://codeleaf.example/j/1",
            details: str = "Join; now, please\nRoom ID: 1") -> CalendarInvite:
    return CalendarInvite(title="Midterm, part\\1", details=details, start=START, end=START + timedelta(hours=1),
                          url=url, uid="exam-1-1@codeleaf")


def test_ics_escapes_text_and_ends_every_line_with_crlf() -> None:
    ics = _invite().ics(NOW)

    assert ics.startswith("BEGIN:VCALENDAR\r\n") and ics.endswith("END:VCALENDAR\r\n")
    assert "SUMMARY:Midterm\\, part\\\\1\r\n" in ics
    assert "DESCRIPTION:Join\\; now\\, please\\nRoom ID: 1\r\n" in ics
    assert "DTSTAMP:20260301T100000Z" in ics and "DTSTART:20260302T040000Z" in ics
    assert "DTEND:20260302T050000Z" in ics and "UID:exam-1-1@codeleaf" in ics
    assert "TRIGGER:-PT15M" in ics and "URL:https://codeleaf.example/j/1" in ics


def test_ics_omits_the_url_line_without_a_url() -> None:
    assert "URL:" not in _invite(url="").ics(NOW)


def test_google_url_carries_utc_dates_and_falls_back_to_codeleaf_location() -> None:
    query = parse_qs(urlparse(_invite(url="").google_url()).query)

    assert query["action"] == ["TEMPLATE"]
    assert query["dates"] == ["20260302T040000Z/20260302T050000Z"]
    assert query["text"] == ["Midterm, part\\1"]
    assert query["location"] == ["CodeLeaf"]
