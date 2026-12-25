"""Composition root: the only place that knows which services exist."""

from codeleaf.app.factory import DEFAULT_SERVICES, Platform, create_app, create_platform

__all__ = ["DEFAULT_SERVICES", "Platform", "create_app", "create_platform"]
