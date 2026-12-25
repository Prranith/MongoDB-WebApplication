"""Builds the domain events identity publishes."""

from __future__ import annotations

from datetime import datetime

from codeleaf.contracts.events import UserRegistered


def user_registered(*, user_id: str, email: str, name: str, at: datetime) -> UserRegistered:
    return UserRegistered(user_id=user_id, email=email, name=name, occurred_at=at)
