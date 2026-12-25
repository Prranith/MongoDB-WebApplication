from __future__ import annotations

from typing import Literal

from pydantic import Field

from codeleaf.common.clock import iso
from codeleaf.common.http.schema import ApiModel
from codeleaf.services.identity.application.colleges import OTHER_VALUE
from codeleaf.services.identity.domain.model import User

# Requests -------------------------------------------------------------------


class SignupIn(ApiModel):
    name: str = Field(max_length=200)
    email: str = Field(max_length=320)
    password: str = Field(max_length=2048)
    college: str = Field(max_length=400)


class EmailIn(ApiModel):
    email: str = Field(max_length=320)


class VerifyIn(ApiModel):
    email: str = Field(max_length=320)
    code: str = Field(max_length=16)


class LoginIn(ApiModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=2048)


class ResetIn(ApiModel):
    token: str = Field(max_length=200)
    new_password: str = Field(max_length=2048)


class ChangePasswordIn(ApiModel):
    current_password: str = Field(max_length=2048)
    new_password: str = Field(max_length=2048)


class LinkIn(ApiModel):
    label: str = Field(default="", max_length=200)
    url: str = Field(max_length=2000)


class PreferencesPatchIn(ApiModel):
    email_notifications: bool | None = None
    assessment_reminders: bool | None = None
    profile_visibility: Literal["members", "public"] | None = None


class ProfilePatchIn(ApiModel):
    """Every field optional; only the fields sent are changed."""

    name: str | None = Field(default=None, max_length=200)
    college: str | None = Field(default=None, max_length=400)
    bio: str | None = Field(default=None, max_length=2000)
    phone: str | None = Field(default=None, max_length=60)
    avatar: str | None = Field(default=None, max_length=1_600_000)
    cover: str | None = Field(default=None, max_length=2_600_000)
    links: list[LinkIn] | None = Field(default=None, max_length=50)
    preferences: PreferencesPatchIn | None = None

    def changes(self) -> dict:
        return self.model_dump(exclude_unset=True)


# Responses ------------------------------------------------------------------


class LinkOut(ApiModel):
    label: str
    url: str


class PreferencesOut(ApiModel):
    email_notifications: bool
    assessment_reminders: bool
    profile_visibility: str


class UserOut(ApiModel):
    """The signed-in user's own account."""

    id: str
    email: str
    name: str
    avatar: str
    cover: str
    college: str
    bio: str
    phone: str
    links: list[LinkOut]
    preferences: PreferencesOut
    email_verified: bool
    created_at: str | None

    @classmethod
    def of(cls, user: User) -> UserOut:
        prefs = user.preferences
        return cls(id=user.id, email=user.email, name=user.display_name, avatar=user.avatar, cover=user.cover,
                   college=user.college, bio=user.bio, phone=user.phone,
                   links=[LinkOut(label=link.label, url=link.url) for link in user.links],
                   preferences=PreferencesOut(email_notifications=prefs.email_notifications,
                                              assessment_reminders=prefs.assessment_reminders,
                                              profile_visibility=prefs.profile_visibility.value),
                   email_verified=user.email_verified, created_at=iso(user.created_at))


class PublicUserOut(ApiModel):
    """What other members may see. Never email or phone."""

    id: str
    name: str
    avatar: str
    college: str
    bio: str
    links: list[LinkOut]

    @classmethod
    def of(cls, user: User) -> PublicUserOut:
        return cls(id=user.id, name=user.display_name, avatar=user.avatar, college=user.college, bio=user.bio,
                   links=[LinkOut(label=link.label, url=link.url) for link in user.links])


class PublicProfileOut(PublicUserOut):
    cover: str
    created_at: str | None
    email: str | None = None  # only when viewing your own profile

    @classmethod
    def of_profile(cls, user: User, *, is_self: bool) -> PublicProfileOut:
        base = PublicUserOut.of(user).model_dump()
        return cls(**base, cover=user.cover, created_at=iso(user.created_at), email=user.email if is_self else None)


class SessionOut(ApiModel):
    authenticated: bool
    user: UserOut | None = None


class SignupStartedOut(ApiModel):
    verification_required: bool = True
    email: str


class CollegesOut(ApiModel):
    items: list[str]
    other_value: str = OTHER_VALUE
