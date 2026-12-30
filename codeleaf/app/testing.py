"""Test harness: build the real app with only the services under test.

Each harness gets a private in-memory MongoDB, a recording event bus and a
frozen clock, so tests are isolated and deterministic::

    def test_something():
        h = Harness(services=["analytics"])
        response = h.client.post("/api/v1/analytics/launches", json={...})
        assert h.events.of_type(SomeEvent)
"""

from __future__ import annotations

from typing import Any, Mapping, Sequence

import mongomock
from fastapi.testclient import TestClient

from codeleaf.app.factory import create_app, create_platform
from codeleaf.common.clock import FrozenClock
from codeleaf.common.config import AppSettings, Env
from codeleaf.common.events import RecordingEventBus
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.persistence.mongo import MongoProvider
from codeleaf.common.security import Principal, PrincipalResolver

TEST_ORIGIN = "http://testserver"


def all_routes(app: Any) -> list[Any]:
    """Every route of ``app``. Newer FastAPI versions keep an included router as one entry of ``app.routes``."""
    found = []
    for route in app.routes:
        nested = getattr(route, "original_router", None)
        found += all_routes(nested) if nested is not None else [route]
    return found


class StaticPrincipalResolver:
    """Resolves session tokens from a dict. Lets tests act as any user
    without the identity service."""

    def __init__(self) -> None:
        self.sessions: dict[str, Principal] = {}

    def resolve(self, session_token: str) -> Principal | None:
        return self.sessions.get(session_token)


def fakes_module(fakes: Mapping[type, Any]) -> ServiceModule:
    """A synthetic service that provides the given contract implementations.

    Lets a service be tested alone: its required contracts are satisfied by
    fakes instead of by the real services.
    """

    class _Fakes(ServiceModule):
        name = "test_fakes"
        provides = tuple(fakes)

        def register(self, ctx: ServiceContext) -> None:
            for interface, implementation in fakes.items():
                ctx.container.provide(interface, implementation)

    return _Fakes()


class Harness:
    def __init__(self, services: Sequence[str], *, env: Mapping[str, str] | None = None,
                 settings: dict[str, Any] | None = None, fake_identity: bool = True,
                 fakes: Mapping[type, Any] | None = None) -> None:
        self.clock = FrozenClock()
        self.events = RecordingEventBus()
        self.mongo = MongoProvider(client=mongomock.MongoClient(tz_aware=True))
        base = {"environment": "test", "secret_key": "test-secret", "rate_limits_enabled": False,
                "prewarm_runtimes": False, "log_level": "WARNING"}
        self.settings = AppSettings(**{**base, **(settings or {})})
        self.platform = create_platform(self.settings, services=services, env=Env(dict(env or {})),
                                        mongo=self.mongo, events=self.events, clock=self.clock,
                                        extra_modules=[fakes_module(fakes)] if fakes else ())
        self.resolver: StaticPrincipalResolver | None = None
        if fake_identity and not self.platform.container.has(PrincipalResolver):
            self.resolver = StaticPrincipalResolver()
            self.platform.container.provide(PrincipalResolver, self.resolver)
        self.app = create_app(platform=self.platform)
        self.client = TestClient(self.app, base_url=TEST_ORIGIN)

    @property
    def container(self):
        return self.platform.container

    def login_as(self, user_id: str, name: str = "Test User", email: str | None = None,
                 client: TestClient | None = None) -> TestClient:
        """Sign ``client`` (default: a new client) in as a fake user."""
        if self.resolver is None:
            raise RuntimeError("login_as needs fake_identity=True")
        token = f"session-{user_id}"
        self.resolver.sessions[token] = Principal(user_id=user_id, name=name, email=email or f"{user_id}@example.com")
        client = client or TestClient(self.app, base_url=TEST_ORIGIN)
        client.cookies.set(self.settings.session_cookie_name, token)
        return client

    def anonymous(self) -> TestClient:
        return TestClient(self.app, base_url=TEST_ORIGIN)
