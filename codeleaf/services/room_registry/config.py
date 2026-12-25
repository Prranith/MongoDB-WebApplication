from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.config import Env


@dataclass(frozen=True)
class RoomRegistryConfig:
    database: str = "codeleaf_room_registry"
    reservation_minutes: int = 30
    max_attempts: int = 500

    @classmethod
    def from_env(cls, env: Env) -> "RoomRegistryConfig":
        return cls(
            database=env.str("ROOM_REGISTRY_DB_NAME", default="codeleaf_room_registry"),
            reservation_minutes=env.int("ROOM_RESERVATION_MINUTES", default=30, minimum=1, maximum=24 * 60),
            max_attempts=env.int("ROOM_ID_MAX_ATTEMPTS", default=500, minimum=1, maximum=5000),
        )
