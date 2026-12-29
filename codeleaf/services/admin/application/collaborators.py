"""Optional collaborators: other services' ``*Admin`` contracts, resolved per call.

A collaborator may be disabled (its service is not in ``CODELEAF_SERVICES``),
so it is looked up lazily every time and each console section degrades on
its own instead of breaking the whole console.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Generic, TypeVar

from codeleaf.common.logging import get_logger
from codeleaf.contracts.exam import ExamAdmin, ExamOperations
from codeleaf.contracts.identity import AccountAdmin, IdentityAdmin
from codeleaf.contracts.jobs import JobsAdmin
from codeleaf.contracts.media import MediaLibrary
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.contracts.platform import PlatformControls
from codeleaf.services.admin.domain.errors import FeatureNotEnabled

log = get_logger(__name__)

T = TypeVar("T")
R = TypeVar("R")


class Collaborator(Generic[T]):
    def __init__(self, service: str, getter: Callable[[], T | None]) -> None:
        self.service = service
        self._getter = getter

    def get(self) -> T | None:
        return self._getter()

    @property
    def enabled(self) -> bool:
        return self.get() is not None

    def require(self) -> T:
        """The collaborator, or ``503 SERVICE_UNAVAILABLE`` naming the service."""
        found = self.get()
        if found is None:
            raise FeatureNotEnabled(self.service)
        return found

    def query(self, call: Callable[[T], R], default: R) -> R:
        """Best-effort read for aggregate pages: ``default`` when disabled or failing."""
        found = self.get()
        if found is None:
            return default
        try:
            return call(found)
        except Exception:  # noqa: BLE001 - one failing section must not break the page
            log.warning("admin_collaborator_failed", service=self.service, exc_info=True)
            return default


def _absent(service: str) -> Collaborator[Any]:
    return Collaborator(service, lambda: None)


@dataclass(frozen=True)
class Collaborators:
    identity: Collaborator[IdentityAdmin]
    exams: Collaborator[ExamAdmin]
    meetings: Collaborator[MeetingAdmin]
    jobs: Collaborator[JobsAdmin]
    media: Collaborator[MediaLibrary]
    accounts: Collaborator[AccountAdmin] = field(default_factory=lambda: _absent("identity"))
    exam_desk: Collaborator[ExamOperations] = field(default_factory=lambda: _absent("exam"))
    platform: Collaborator[PlatformControls] = field(default_factory=lambda: _absent("platform_controls"))

    def capabilities(self) -> dict[str, bool]:
        return {c.service: c.enabled for c in (self.identity, self.exams, self.meetings, self.jobs, self.media)}

    @classmethod
    def from_getters(cls, resolve: Callable[[type], Callable[[], Any]]) -> Collaborators:
        """Build from ``container.lazy``-style getter factories."""
        return cls(identity=Collaborator("identity", resolve(IdentityAdmin)),
                   exams=Collaborator("exam", resolve(ExamAdmin)),
                   meetings=Collaborator("meeting", resolve(MeetingAdmin)),
                   jobs=Collaborator("jobs", resolve(JobsAdmin)),
                   media=Collaborator("media", resolve(MediaLibrary)),
                   accounts=Collaborator("identity", resolve(AccountAdmin)),
                   exam_desk=Collaborator("exam", resolve(ExamOperations)),
                   platform=Collaborator("platform_controls", resolve(PlatformControls)))
