from __future__ import annotations

import pytest

from codeleaf.app.testing import Harness
from codeleaf.services.jobs.tests.support import Jobs


@pytest.fixture
def harness() -> Harness:
    return Harness(services=["jobs"])


@pytest.fixture
def jobs(harness: Harness) -> Jobs:
    helper = Jobs(harness)
    helper.registry.register("test.echo", lambda ctx: {"echo": dict(ctx.payload), "attempt": ctx.attempt})
    return helper
