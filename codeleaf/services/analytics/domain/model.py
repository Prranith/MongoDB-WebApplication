"""Analytics domain: the counters and what makes a valid client id."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from enum import Enum

_CLIENT_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_COLLECTION = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")


class Counter(str, Enum):
    LAUNCHES = "launches"
    QUERIES = "queries"
    SCHEMA_VIEWS = "schema_views"


@dataclass(frozen=True)
class ClientId:
    """An anonymous, browser-generated identifier. Never personal data."""

    value: str

    def __post_init__(self) -> None:
        if not _CLIENT_ID.match(self.value):
            raise ValueError("clientId must be 8-64 letters, digits, '-' or '_'")


def is_valid_collection_name(name: str) -> bool:
    return bool(_COLLECTION.match(name))


@dataclass(frozen=True)
class AnalyticsSnapshot:
    launches: int = 0
    unique_visitors: int = 0
    active_users: int = 0
    queries: int = 0
    schema_views: int = 0
    collection_views: dict[str, int] = field(default_factory=dict)
