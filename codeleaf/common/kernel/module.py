"""The plugin contract every service implements.

A service is a package ``codeleaf.services.<name>`` whose ``module.py``
defines ``Module``, a :class:`ServiceModule` subclass. The module declares:

* ``provides``  contract interfaces it binds in the container,
* ``requires``  interfaces it cannot work without,
* ``optional``  interfaces it uses when present and degrades without.

The loader orders modules so that providers are registered before their
consumers, and refuses to start if a required interface has no provider. This
is what makes a feature pluggable: remove a service from
``CODELEAF_SERVICES`` and either everything still starts, or start-up names
exactly which service needed it.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import TYPE_CHECKING, ClassVar

from codeleaf.common.clock import Clock
from codeleaf.common.config import AppSettings, Env
from codeleaf.common.events import EventBus
from codeleaf.common.kernel.container import Container

if TYPE_CHECKING:
    from collections.abc import Sequence

    from fastapi import APIRouter

    from codeleaf.common.http.edge_cache import EdgeCacheRule

    from codeleaf.common.persistence.mongo import MongoProvider
    from codeleaf.common.ratelimit import RateLimiter


@dataclass(frozen=True)
class ServiceContext:
    """Platform facilities handed to every module at registration time."""

    settings: AppSettings
    env: Env
    container: Container
    events: EventBus
    clock: Clock
    mongo: "MongoProvider"
    rate_limiter: "RateLimiter"


class ServiceModule(ABC):
    name: ClassVar[str]
    provides: ClassVar[tuple[type, ...]] = ()
    requires: ClassVar[tuple[type, ...]] = ()
    optional: ClassVar[tuple[type, ...]] = ()

    @abstractmethod
    def register(self, ctx: ServiceContext) -> None:
        """Build the service's objects and bind everything in ``provides``.

        ``requires`` interfaces may be resolved here: their providers are
        guaranteed to have registered first. ``optional`` interfaces must be
        resolved lazily (in ``start`` or per call with
        ``ctx.container.resolve_optional``), because their provider may
        register later or not at all.
        """

    def routers(self, ctx: ServiceContext) -> list["APIRouter"]:
        """HTTP routers to mount. Called after every module has registered."""
        return []

    def edge_cache(self) -> "Sequence[EdgeCacheRule]":
        """GET routes whose responses are public and the same for every caller, so a CDN may share them.

        See :mod:`codeleaf.common.http.edge_cache`. Most services have none.
        """
        return ()

    def start(self, ctx: ServiceContext) -> None:  # noqa: B027 - optional hook (Template Method)
        """Wire event subscriptions and background warm-up. Called last."""
