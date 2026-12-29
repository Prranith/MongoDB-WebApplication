from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class PlatformControlsConfig:
    #: The platform's own database (``app.placement.PLATFORM_DB``), beside the live rate limits.
    database: str = "codeleaf_platform"
    collection: str = "live_settings"
    document: str = "platform_controls"
    #: How long an instance may act on what it last read.
    refresh_seconds: float = 10.0
