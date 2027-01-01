"""Request bodies of the console's control routes (platform switches, accounts, exams, meetings, jobs)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import AwareDatetime, Field

from codeleaf.common.http.schema import ApiModel


# Platform --------------------------------------------------------------------
class FeatureIn(ApiModel):
    enabled: bool
    message: str = Field("", max_length=300, description="Shown to people who meet the paused feature.")


class MaintenanceIn(ApiModel):
    enabled: bool
    message: str = Field("", max_length=300)
    include_running: bool = Field(False, description="Also stop exams and meetings that are already running.")


class AnnouncementIn(ApiModel):
    text: str = Field(min_length=1, max_length=500)
    level: Literal["info", "warning", "critical"] = "info"
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None


# Accounts --------------------------------------------------------------------
class AccountPatchIn(ApiModel):
    name: str | None = Field(None, max_length=200)
    college: str | None = Field(None, max_length=300)
    email_verified: bool | None = None

    def changes(self) -> dict[str, Any]:
        return self.model_dump(exclude_none=True)


class NewAccountIn(ApiModel):
    name: str = Field(min_length=1, max_length=200)
    email: str = Field(min_length=3, max_length=254)
    college: str = Field(min_length=1, max_length=300)
    invite: bool = Field(True, description="E-mail a link with which the person chooses a password.")


class BulkUsersIn(ApiModel):
    action: Literal["suspend", "activate", "sign_out"]
    user_ids: list[str] = Field(min_length=1, max_length=100)


# Exams -----------------------------------------------------------------------
class ExamSettingsIn(ApiModel):
    timed: bool | None = None
    duration_minutes: int | None = Field(None, ge=1, le=300)
    fullscreen_required: bool | None = None
    block_copy_paste: bool | None = None
    max_fullscreen_exits: int | None = Field(None, ge=1, le=20)
    max_copy_paste_attempts: int | None = Field(None, ge=1, le=50)
    reveal_hidden_failures: bool | None = None
    strict_proctoring: bool | None = None


class ExamPatchIn(ApiModel):
    title: str | None = Field(None, min_length=1, max_length=120)
    settings: ExamSettingsIn = Field(default_factory=ExamSettingsIn)

    def setting_changes(self) -> dict[str, Any]:
        return self.settings.model_dump(exclude_none=True)


class ExamScheduleIn(ApiModel):
    start_at: AwareDatetime | None = Field(None, description="null clears the schedule")
    confirmed: bool = False
    tz_offset_minutes: int = Field(0, ge=-840, le=840)
    tz_label: str = Field("UTC", max_length=64)


class ExtendIn(ApiModel):
    minutes: int = Field(ge=1, le=300)


class LockIn(ApiModel):
    locked: bool


class RemoveParticipantIn(ApiModel):
    reason: str = Field("", max_length=200, description="Shown to the student.")
    keep_score: bool = True


# Meetings ----------------------------------------------------------------------
class RemovePeerIn(ApiModel):
    bar_account: bool = Field(False, description="Also refuse the person's account, not only this browser.")


# Queue -------------------------------------------------------------------------
class BulkJobsIn(ApiModel):
    action: Literal["retry", "cancel"]
    ids: list[str] = Field(default_factory=list, max_length=100)
    kind: str = Field("", max_length=80, description='With no ids: only this kind; "" means every kind.')
    limit: int = Field(100, ge=1, le=500)


class PurgeJobsIn(ApiModel):
    older_than_hours: float = Field(ge=0, le=24 * 365)
    states: list[Literal["done", "failed", "superseded"]] = Field(
        default_factory=lambda: ["done", "superseded"], min_length=1)
    limit: int = Field(5000, ge=1, le=10_000)
