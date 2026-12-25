"""Profiles: the signed-in user's own account, member search and public profiles."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.errors import NotFound
from codeleaf.common.pagination import clamp_limit, decode_cursor, trim_overfetch
from codeleaf.services.identity.application.colleges import CollegeDirectory
from codeleaf.services.identity.application.ports import UserRepository, UserSearch
from codeleaf.services.identity.domain.model import User
from codeleaf.services.identity.domain.policies import ProfilePolicy

SEARCH_DEFAULT_LIMIT = 20
SEARCH_MAX_LIMIT = 50


@dataclass(frozen=True)
class PublicProfile:
    user: User
    is_self: bool


@dataclass(frozen=True)
class UserPage:
    items: list[User]
    next_cursor: str | None


class ProfileService:
    """The caller's own profile, other members' public profiles, and the people search."""

    def __init__(self, *, users: UserRepository, search: UserSearch, policy: ProfilePolicy,
                 colleges: CollegeDirectory, clock: Clock) -> None:
        self._users = users
        self._search = search
        self._policy = policy
        self._colleges = colleges
        self._clock = clock

    def me(self, user_id: str) -> User:
        user = self._users.get(user_id)
        if user is None or not user.is_active:
            raise NotFound("Account not found")
        return user

    def update(self, user_id: str, changes: dict[str, Any]) -> User:
        current = self.me(user_id)
        cleaned = self._policy.clean(changes, current.preferences)
        if not cleaned:
            return current
        if "college" in cleaned:
            self._colleges.remember(cleaned["college"])
        updated = self._users.update_profile(user_id, cleaned, self._clock.now())
        if updated is None:
            raise NotFound("Account not found")
        return updated

    def public_profile(self, viewer_id: str, user_id: str) -> PublicProfile:
        user = self._users.get(user_id)
        if user is None or not user.is_active:
            raise NotFound("Profile not found")
        return PublicProfile(user=user, is_self=user.id == viewer_id)

    def search(self, text: str, *, cursor: str | None, limit: int | None) -> UserPage:
        query = (text or "").strip()[:80]
        if not query:
            return UserPage(items=[], next_cursor=None)
        size = clamp_limit(limit, default=SEARCH_DEFAULT_LIMIT, maximum=SEARCH_MAX_LIMIT)
        after = (decode_cursor(cursor) or {}).get("after")
        found = self._search.search(query, after=str(after) if after else None, limit=size + 1)
        items, next_cursor = trim_overfetch(found, size, lambda user: {"after": user.id})
        return UserPage(items=items, next_cursor=next_cursor)
