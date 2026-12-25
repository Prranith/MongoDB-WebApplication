"""Translating driver failures into the port's ``StoreUnavailable``."""

from __future__ import annotations

import functools
from collections.abc import Callable
from typing import TypeVar

from pymongo.errors import ConnectionFailure

from codeleaf.services.jobs.application.ports import StoreUnavailable

F = TypeVar("F", bound=Callable)


def store_call(fn: F) -> F:
    """Network-level failures (server unreachable, timeouts) become
    ``StoreUnavailable``; everything else is a bug and propagates."""

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except ConnectionFailure as exc:
            raise StoreUnavailable() from exc

    return wrapper  # type: ignore[return-value]
