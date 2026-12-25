"""Pure rules over rate-limit telemetry: who was blocked, where, and how often."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any

from codeleaf.common.clock import iso
from codeleaf.services.admin.domain.timeline import parse_moment

TOO_MANY_REQUESTS = 429


def summarize_blocked(rows: Iterable[Mapping[str, Any]], since: datetime, *,
                      top: int = 50) -> list[dict[str, Any]]:
    """Group 429 rows at or after ``since`` by (subject, route), most-blocked first.

    Each group is ``{subject, route, count, last}`` with ``last`` as ISO text. The
    sort is stable, so groups with the same count keep first-seen order.
    """
    groups: dict[tuple[str, str], dict[str, Any]] = {}
    for row in rows:
        at = parse_moment(row.get("at"))
        if row.get("status") != TOO_MANY_REQUESTS or at is None or at < since:
            continue
        key = (str(row.get("subject", "")), str(row.get("route", "")))
        group = groups.setdefault(key, {"subject": key[0], "route": key[1], "count": 0, "last": at})
        group["count"] += 1
        group["last"] = max(group["last"], at)
    ranked = sorted(groups.values(), key=lambda g: -g["count"])[:top]
    return [{**g, "last": iso(g["last"])} for g in ranked]
