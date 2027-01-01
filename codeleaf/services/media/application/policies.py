"""Who may upload and view media, per scope kind (plugin registry).

Implements :class:`codeleaf.contracts.media.MediaScopes`. The owners of scope
kinds (exam owns ``"exam"``) register their :class:`MediaAccessPolicy` at
start-up; media itself knows nothing about them.
"""

from __future__ import annotations

import threading

from codeleaf.common.errors import Forbidden, NotFound
from codeleaf.common.security import Principal
from codeleaf.contracts.media import MediaAccessPolicy
from codeleaf.services.media.domain.model import Scope


class PolicyRegistry:
    def __init__(self) -> None:
        self._policies: dict[str, MediaAccessPolicy] = {}
        self._lock = threading.Lock()

    # MediaScopes -------------------------------------------------------------
    def register(self, scope_kind: str, policy: MediaAccessPolicy) -> None:
        with self._lock:
            self._policies[scope_kind] = policy

    # Checks used by the use cases ------------------------------------------
    def ensure_can_upload(self, principal: Principal, scope: Scope) -> None:
        if not self._policy(scope.kind).can_upload(principal, scope.id):
            raise Forbidden("You cannot add or remove images here")

    def ensure_can_view(self, principal: Principal, scope: Scope) -> None:
        if not self._policy(scope.kind).can_view(principal, scope.id):
            raise Forbidden("You cannot view this image")

    def ensure_can_delete(self, principal: Principal, scope: Scope) -> None:
        policy = self._policy(scope.kind)
        allowed = getattr(policy, "can_delete", policy.can_upload)
        if not allowed(principal, scope.id):
            raise Forbidden("You cannot add or remove images here")

    def _policy(self, scope_kind: str) -> MediaAccessPolicy:
        with self._lock:
            policy = self._policies.get(scope_kind)
        if policy is None:
            raise NotFound("Unknown media scope")
        return policy
