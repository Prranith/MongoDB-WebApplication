"""Reusable FastAPI dependencies.

Routers receive their application services by constructor injection (a
module's ``routers()`` builds the router around the objects it registered),
so these helpers only cover cross-cutting concerns.
"""

from __future__ import annotations

from collections.abc import Callable

from fastapi import Request

from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import caller_subject


def rate_limited(limiter: RateLimitGate, rule: str,
                 subject: Callable[[Request], str] = caller_subject) -> Callable[[Request], None]:
    """``Depends(rate_limited(limiter, "workspace.run"))`` takes one token per call."""

    def dependency(request: Request) -> None:
        limiter.check(rule, subject(request))

    dependency.__name__ = f"rate_limit_{rule.replace('.', '_')}"
    return dependency
