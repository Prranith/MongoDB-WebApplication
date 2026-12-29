"""The state of the platform's switches, read tolerantly from the stored settings.

A missing, unknown or malformed value always means "on, no maintenance, no
announcement": a broken settings document can never close the platform.
"""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from codeleaf.contracts.platform import ANNOUNCEMENT_LEVELS
from codeleaf.services.platform_controls.domain import catalogue

MAX_MESSAGE = 300
MAX_ANNOUNCEMENT = 500


@dataclass(frozen=True)
class Switch:
    enabled: bool = True
    message: str = ""
    updated_by: str = ""
    updated_at: datetime | None = None


@dataclass(frozen=True)
class Maintenance:
    enabled: bool = False
    message: str = ""
    include_running: bool = False
    updated_by: str = ""
    updated_at: datetime | None = None

    @property
    def shown_message(self) -> str:
        return self.message or catalogue.MAINTENANCE_MESSAGE


@dataclass(frozen=True)
class Announcement:
    text: str
    level: str = "info"
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    updated_by: str = ""
    updated_at: datetime | None = None

    def active(self, now: datetime) -> bool:
        return (self.starts_at is None or self.starts_at <= now) and (self.ends_at is None or now < self.ends_at)

    @property
    def id(self) -> str:
        """Changes with the content, so a browser that dismissed one announcement still shows the next."""
        return hashlib.sha256(f"{self.level}|{self.text}|{self.starts_at}".encode()).hexdigest()[:12]


@dataclass(frozen=True)
class Block:
    """A feature that is off, and what to tell the person who asked for it."""

    feature: str
    message: str


@dataclass(frozen=True)
class PlatformState:
    switches: Mapping[str, Switch] = field(default_factory=dict)
    maintenance: Maintenance = field(default_factory=Maintenance)
    announcement: Announcement | None = None

    def switch(self, key: str) -> Switch:
        return self.switches.get(key) or Switch(enabled=catalogue.BY_KEY[key].enabled)

    def block_for(self, key: str) -> Block | None:
        """Why ``key`` is off (its own switch, or its parent's), or None while it is on."""
        feature = catalogue.BY_KEY.get(key)
        if feature is None:
            return None
        if feature.parent:
            above = self.block_for(feature.parent)
            if above is not None:
                return Block(key, above.message)
        switch = self.switch(key)
        return None if switch.enabled else Block(key, switch.message or feature.message)

    def blocks(self) -> list[Block]:
        return [block for block in (self.block_for(f.key) for f in catalogue.FEATURES) if block is not None]

    def any_language_off(self) -> bool:
        return any(not self.switch(f.key).enabled for f in catalogue.FEATURES if f.parent == catalogue.CODE_RUNS)


def parse_state(doc: Mapping[str, Any]) -> PlatformState:
    features = _mapping(doc.get("features"))
    switches = {key: _switch(features[key]) for key in catalogue.BY_KEY if isinstance(features.get(key), Mapping)}
    return PlatformState(switches, _maintenance(_mapping(doc.get("maintenance"))),
                         _announcement(_mapping(doc.get("announcement"))))


def _switch(raw: Mapping[str, Any]) -> Switch:
    # Only an explicit false switches a feature off.
    return Switch(raw.get("enabled") is not False, _text(raw.get("message"), MAX_MESSAGE),
                  _text(raw.get("updatedBy"), 200), _moment(raw.get("updatedAt")))


def _maintenance(raw: Mapping[str, Any]) -> Maintenance:
    return Maintenance(raw.get("enabled") is True, _text(raw.get("message"), MAX_MESSAGE),
                       raw.get("includeRunning") is True, _text(raw.get("updatedBy"), 200),
                       _moment(raw.get("updatedAt")))


def _announcement(raw: Mapping[str, Any]) -> Announcement | None:
    text = _text(raw.get("text"), MAX_ANNOUNCEMENT)
    if not text:
        return None
    level = raw.get("level")
    return Announcement(text, level if level in ANNOUNCEMENT_LEVELS else "info", _moment(raw.get("startsAt")),
                        _moment(raw.get("endsAt")), _text(raw.get("updatedBy"), 200), _moment(raw.get("updatedAt")))


def _mapping(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _text(value: Any, limit: int) -> str:
    return value.strip()[:limit] if isinstance(value, str) else ""


def _moment(value: Any) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
