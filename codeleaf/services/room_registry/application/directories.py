"""The room-owning services' directories, registered at start-up (plugin registry).

The registry never reads another service's data: it asks each registered
:class:`RoomDirectory` whether it owns a number.
"""

from __future__ import annotations

import threading

from codeleaf.common.errors import ServiceUnavailable
from codeleaf.common.logging import get_logger
from codeleaf.contracts.room_ids import RoomDirectory, RoomKind

log = get_logger(__name__)

#: How often one directory is asked again before the check counts as failed.
_LOOKUP_ATTEMPTS = 2


class DirectoryRegistry:
    def __init__(self) -> None:
        self._directories: dict[RoomKind, list[RoomDirectory]] = {}
        self._lock = threading.Lock()

    def register(self, kind: RoomKind, directory: RoomDirectory) -> None:
        with self._lock:
            entries = self._directories.setdefault(RoomKind(kind), [])
            if directory not in entries:
                entries.append(directory)

    def owner_of(self, room_id: str) -> RoomKind | None:
        """The kind of the room that owns ``room_id``; failing directories are skipped."""
        for kind, directory in self._snapshot():
            try:
                if directory.room_exists(room_id):
                    return kind
            except Exception:  # noqa: BLE001 - one broken owner must not break lookups
                log.warning("room_directory_failed", kind=kind.value, exc_info=True)
        return None

    def is_used(self, room_id: str) -> bool:
        """True when any owner has the number.

        Raises :class:`ServiceUnavailable` when an owner cannot be asked: the
        number is then never handed out, and the caller answers at once
        instead of trying every other number against the same outage.
        """
        return any(self._owns(kind, directory, room_id) for kind, directory in self._snapshot())

    @staticmethod
    def _owns(kind: RoomKind, directory: RoomDirectory, room_id: str) -> bool:
        for _ in range(_LOOKUP_ATTEMPTS):
            try:
                return directory.room_exists(room_id)
            except Exception:  # noqa: BLE001
                log.warning("room_directory_failed", kind=kind.value, exc_info=True)
        raise ServiceUnavailable("Room numbers cannot be checked right now; please try again shortly.")

    def _snapshot(self) -> list[tuple[RoomKind, RoomDirectory]]:
        with self._lock:
            return [(kind, directory) for kind, entries in self._directories.items() for directory in entries]
