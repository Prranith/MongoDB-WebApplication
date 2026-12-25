"""Validation rules for account data. Pure functions and small policy objects.

Every rule raises :class:`ValidationFailed` with ``details.fields`` so the
client can point at the offending input.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Any

from codeleaf.common.errors import ValidationFailed
from codeleaf.services.identity.domain.model import Link, Preferences, ProfileVisibility

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_PHONE = re.compile(r"^\+?[0-9 ()\-]{6,30}$")
_CODE = re.compile(r"^[0-9]{6}$")
_HTTP = ("https://", "http://")


def invalid(field: str, message: str) -> ValidationFailed:
    return ValidationFailed(message, details={"fields": [{"field": field, "message": message}]})


def normalize_email(raw: str | None) -> str:
    return (raw or "").strip().lower()


def valid_email(raw: str | None) -> str:
    email = normalize_email(raw)
    if len(email) > 254 or not _EMAIL.match(email):
        raise invalid("email", "Enter a valid email address.")
    return email


def valid_name(raw: str | None) -> str:
    name = (raw or "").strip()
    if not 2 <= len(name) <= 100:
        raise invalid("name", "Name must be between 2 and 100 characters.")
    return name


def valid_college(raw: str | None) -> str:
    college = (raw or "").strip()
    if not 2 <= len(college) <= 180:
        raise invalid("college", "College or university is required.")
    return college


def valid_code(raw: str | None) -> str:
    code = (raw or "").strip()
    if not _CODE.match(code):
        raise invalid("code", "Enter the 6-digit code from the email.")
    return code


@dataclass(frozen=True)
class PasswordPolicy:
    min_length: int = 10
    max_length: int = 1024

    def check(self, password: str | None, field: str = "password") -> str:
        value = password or ""
        if len(value) < self.min_length:
            raise invalid(field, f"Password must contain at least {self.min_length} characters.")
        if len(value) > self.max_length:
            raise invalid(field, f"Password must be at most {self.max_length} characters.")
        return value


Rule = Callable[[Any], Any]


class ProfilePolicy:
    """Cleans a partial profile update. Rules are a registry keyed by field,
    so a new editable field is one entry, not another ``if``."""

    AVATAR_MAX_BYTES = 1_500_000
    COVER_MAX_BYTES = 2_500_000
    MAX_LINKS = 20

    def __init__(self) -> None:
        self._rules: dict[str, Rule] = {
            "name": valid_name,
            "college": valid_college,
            "bio": _text("bio", 500),
            "phone": _phone,
            "avatar": _image("avatar", "Profile photo", self.AVATAR_MAX_BYTES),
            "cover": _image("cover", "Cover image", self.COVER_MAX_BYTES),
            "links": self._links,
        }

    @property
    def fields(self) -> frozenset[str]:
        return frozenset(self._rules) | {"preferences"}

    def clean(self, changes: dict[str, Any], current: Preferences) -> dict[str, Any]:
        cleaned: dict[str, Any] = {}
        for key, value in changes.items():
            if key == "preferences":
                cleaned[key] = merge_preferences(current, value or {})
            elif key in self._rules:
                cleaned[key] = self._rules[key](value)
        return cleaned

    def _links(self, value: Any) -> tuple[Link, ...]:
        items = list(value or [])
        if len(items) > self.MAX_LINKS:
            raise invalid("links", f"Add at most {self.MAX_LINKS} links.")
        links = []
        for index, item in enumerate(items):
            url = str(_get(item, "url") or "").strip()
            label = str(_get(item, "label") or "").strip() or "Website"
            if not url.startswith(_HTTP) or len(url) > 300:
                raise invalid(f"links.{index}.url", "Links must start with https:// or http:// (max 300 characters).")
            links.append(Link(label=label[:40], url=url))
        return tuple(links)


def merge_preferences(current: Preferences, patch: dict[str, Any]) -> Preferences:
    updates: dict[str, Any] = {}
    for key in ("email_notifications", "assessment_reminders"):
        if patch.get(key) is not None:
            updates[key] = bool(patch[key])
    visibility = patch.get("profile_visibility")
    if visibility is not None:
        try:
            updates["profile_visibility"] = ProfileVisibility(visibility)
        except ValueError as exc:
            raise invalid("preferences.profileVisibility", "Visibility must be 'members' or 'public'.") from exc
    return replace(current, **updates)


def _get(item: Any, key: str) -> Any:
    return item.get(key) if isinstance(item, dict) else getattr(item, key, None)


def _text(field: str, limit: int) -> Rule:
    def rule(value: Any) -> str:
        text = str(value or "").strip()
        if len(text) > limit:
            raise invalid(field, f"{field.capitalize()} must be at most {limit} characters.")
        return text

    return rule


def _phone(value: Any) -> str:
    phone = str(value or "").strip()
    if phone and not _PHONE.match(phone):
        raise invalid("phone", "Enter a valid phone number.")
    return phone


def _image(field: str, label: str, max_bytes: int) -> Rule:
    limit_mb = max_bytes / 1_000_000

    def rule(value: Any) -> str:
        data = str(value or "")
        if data and (not data.startswith("data:image/") or len(data) > max_bytes):
            raise invalid(field, f"{label} must be an image smaller than {limit_mb:g} MB.")
        return data

    return rule
