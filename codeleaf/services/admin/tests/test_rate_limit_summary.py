"""summarize_blocked: grouping and ranking of 429 rows."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from codeleaf.services.admin.domain.rate_limits import summarize_blocked

NOW = datetime(2026, 12, 25, 12, 0, tzinfo=UTC)
SINCE = NOW - timedelta(hours=1)


def _row(subject: str, route: str, minutes_ago: int, *, status: int = 429, as_text: bool = False) -> dict:
    at = NOW - timedelta(minutes=minutes_ago)
    return {"subject": subject, "route": route, "status": status,
            "at": at.isoformat().replace("+00:00", "Z") if as_text else at}


def test_skips_rows_outside_the_window_and_non_429_rows() -> None:
    rows = [_row("user:a", "/run", 90), _row("user:a", "/run", 5, status=200), {"status": 429, "at": None}]
    assert summarize_blocked(rows, SINCE) == []


def test_groups_by_subject_and_route_with_counts_and_last_seen() -> None:
    rows = [_row("user:a", "/run", 30), _row("user:a", "/run", 10, as_text=True), _row("user:a", "/query", 20)]

    summary = summarize_blocked(rows, SINCE)

    assert summary[0] == {"subject": "user:a", "route": "/run", "count": 2, "last": "2026-12-25T11:50:00Z"}
    assert summary[1]["route"] == "/query" and summary[1]["count"] == 1


def test_ranks_most_blocked_first_keeping_first_seen_order_on_ties_and_limits_to_top() -> None:
    rows = [_row("ip:1", "/a", 5), _row("ip:2", "/a", 5), _row("ip:3", "/a", 5), _row("ip:3", "/a", 4)]

    summary = summarize_blocked(rows, SINCE, top=2)

    assert [g["subject"] for g in summary] == ["ip:3", "ip:1"]
