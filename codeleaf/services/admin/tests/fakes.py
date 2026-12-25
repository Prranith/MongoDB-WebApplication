"""In-memory fakes of the ``*Admin`` contracts and a signed-in console client."""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.app.testing import Harness
from codeleaf.contracts.exam import ExamAdmin
from codeleaf.contracts.identity import AccountActivity, IdentityAdmin, UserDetail, UserListPage, UserSummary
from codeleaf.contracts.jobs import JobsAdmin
from codeleaf.contracts.media import MediaContent, MediaLibrary, MediaRef
from codeleaf.contracts.meeting import MeetingAdmin

ADMIN_EMAIL = "ops@example.com"
ADMIN_PASSWORD = "  correct horse battery  "
T0 = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
MEDIA_ID = "a" * 32
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


def pbkdf2_hash(password: str, salt: str = "pepper", iterations: int = 1000) -> str:
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), iterations).hex()
    return f"pbkdf2:sha256:{iterations}${salt}${digest}"


def admin_env(role: str = "super_admin", **extra: str) -> dict[str, str]:
    return {"ADMIN_EMAIL": ADMIN_EMAIL, "ADMIN_PASSWORD_HASH": pbkdf2_hash(ADMIN_PASSWORD), "ADMIN_ROLE": role,
            **extra}


class FakeIdentityAdmin:
    def __init__(self) -> None:
        self.users = {f"u{i}": UserSummary(id=f"u{i}", name=f"User {i}", email=f"u{i}@example.com",
                                           created_at=T0 + timedelta(days=i)) for i in range(1, 4)}
        self.sessions = {uid: 2 for uid in self.users}
        self.calls: list[tuple[Any, ...]] = []

    def list_users(self, *, query: str = "", status: str = "", cursor: str | None = None,
                   limit: int = 50) -> UserListPage:
        self.calls.append(("list_users", query, status, cursor, limit))
        items = [u for u in self.users.values() if query in u.email and (not status or u.status == status)]
        return UserListPage(items=items[:limit], next_cursor="next" if len(items) > limit else None,
                            total=len(items))

    def user_detail(self, user_id: str) -> UserDetail | None:
        user = self.users.get(user_id)
        if user is None:
            return None
        return UserDetail(user=user, profile={"bio": "hi", "passwordHash": "leak"},
                          sessions=[{"createdAt": T0, "tokenHash": "leak"}],
                          auth_events=[{"type": "sign_in", "createdAt": T0}])

    def revoke_sessions(self, user_id: str) -> int:
        self._require(user_id)
        revoked, self.sessions[user_id] = self.sessions[user_id], 0
        return revoked

    def set_status(self, user_id: str, status: str) -> UserSummary:
        """Mirrors the contract: suspending signs the account out everywhere."""
        self.users[user_id] = replace(self._require(user_id), status=status)
        if status != "active":
            self.sessions[user_id] = 0
        return self.users[user_id]

    def delete_user(self, user_id: str) -> None:
        self._require(user_id)
        del self.users[user_id]

    def recent_auth_events(self, limit: int = 300) -> list[dict[str, Any]]:
        return [{"type": "sign_in", "email": "u1@example.com", "createdAt": T0, "token": "leak"}][:limit]

    def stats(self) -> dict[str, int]:
        return {"users": len(self.users), "activeSessions": sum(self.sessions.values())}

    def account_activity(self, user_ids: list[str]) -> dict[str, AccountActivity]:
        self.calls.append(("account_activity", tuple(user_ids)))
        return {uid: AccountActivity(user_id=uid, name=self.users[uid].name, email=self.users[uid].email,
                                     avatar="data:image/png;base64,AAAA" if uid == "u1" else "",
                                     has_avatar=uid == "u1", providers=("password",), email_verified=uid != "u3",
                                     active_sessions=self.sessions.get(uid, 0),
                                     last_seen_at=T0 if uid == "u2" else None)
                for uid in user_ids if uid in self.users}

    def _require(self, user_id: str) -> UserSummary:
        if user_id not in self.users:
            raise NotFound("User not found")
        return self.users[user_id]


class FakeExamAdmin:
    def __init__(self) -> None:
        self.exams = [{"roomId": f"1234567890{i}", "title": f"Exam {i}", "status": "live",
                       "createdAt": (T0 - timedelta(hours=i)).isoformat(), "hostToken": "leak"} for i in range(5)]
        self.calls: list[tuple[Any, ...]] = []

    def list_exams(self, *, status: str = "", before: datetime | None = None, limit: int = 50) -> list[dict[str, Any]]:
        self.calls.append(("list_exams", status, before, limit))
        rows = [e for e in self.exams if before is None or datetime.fromisoformat(e["createdAt"]) < before]
        return rows[:limit]

    def exam_detail(self, room_id: str, *, page: int = 1, limit: int = 100, query: str = "") -> dict[str, Any] | None:
        self.calls.append(("exam_detail", room_id, page, limit, query))
        exam = next((e for e in self.exams if e["roomId"] == room_id), None)
        return {"room": exam, "participants": [], "startedAt": T0} if exam else None

    def force_end(self, room_id: str, *, actor: str) -> dict[str, Any]:
        self.calls.append(("force_end", room_id, actor))
        if not any(e["roomId"] == room_id for e in self.exams):
            raise NotFound("Exam not found")
        return {"roomId": room_id, "status": "ended"}

    def purge(self, room_id: str, *, actor: str) -> None:
        self.calls.append(("purge", room_id, actor))
        self.exams = [e for e in self.exams if e["roomId"] != room_id]

    def exams_of_user(self, user_id: str) -> dict[str, list[dict[str, Any]]]:
        return {"hosted": [{"roomId": "12345678900", "createdAt": T0}], "joined": []}

    def stats(self) -> dict[str, int]:
        return {"exams": len(self.exams), "live": len(self.exams)}

    def exam_paper(self, room_id: str) -> dict[str, Any] | None:
        self.calls.append(("exam_paper", room_id))
        if not any(e["roomId"] == room_id for e in self.exams):
            return None
        return {"paperVersion": "v2",
                "questions": [{"id": "q1", "title": "Pick one", "type": "mcq", "hostToken": "leak",
                               "media": [{"id": MEDIA_ID, "url": None}], "mcq": {"correctOptions": [1]}}],
                "datasets": [{"datasetId": "d1", "name": "Orders", "docCount": 2, "sample": [{"_id": 1}]}],
                "paperAudit": [{"paperVersion": "v2", "at": T0, "by": "mentor-1", "questionCount": 1}],
                "mediaIds": [MEDIA_ID, "f" * 32]}


class FakeMeetingAdmin:
    def __init__(self) -> None:
        self.meetings = [{"roomId": "22222222222", "title": "Standup", "activeAt": T0, "hostToken": "leak",
                          "isOpen": True, "createdAt": T0},
                         {"roomId": "44444444444", "title": "Empty", "activeAt": T0, "isOpen": False,
                          "createdAt": T0 - timedelta(hours=1)}]
        self.closed: list[tuple[str, str]] = []
        self.deleted: list[tuple[str, str]] = []
        self.calls: list[tuple[Any, ...]] = []

    def list_meetings(self, *, before: datetime | None = None, limit: int = 50,
                      status: str = "") -> list[dict[str, Any]]:
        self.calls.append(("list_meetings", status))
        rows = [m for m in self.meetings if before is None or m["createdAt"] < before]
        if status:
            rows = [m for m in rows if m["isOpen"] == (status == "open")]
        return rows[:limit]

    def meeting_detail(self, room_id: str) -> dict[str, Any] | None:
        found = next((m for m in self.meetings if m["roomId"] == room_id), None)
        if found is None:
            return None
        return {**found, "events": [{"id": "e1", "kind": "chat", "peerId": "p1", "createdAt": T0,
                                     "payload": {"text": "hi"}}]}

    def close(self, room_id: str, *, actor: str) -> None:
        self.closed.append((room_id, actor))

    def delete(self, room_id: str, *, actor: str) -> None:
        self.deleted.append((room_id, actor))

    def meetings_of_user(self, user_id: str) -> list[dict[str, Any]]:
        return [{"roomId": "22222222222"}]

    def stats(self) -> dict[str, int]:
        return {"open": 1}


class FakeJobsAdmin:
    def __init__(self) -> None:
        self.jobs = {"job_1": {"id": "job_1", "kind": "exam.grade", "state": "failed", "createdAt": T0,
                               "owner": "user:u1", "meta": {"roomId": "12345678900"}}}
        self.queue_settings: dict[str, Any] = {"slots": 4}
        self.updates: list[tuple[dict[str, Any], str]] = []
        self.recent_calls: list[dict[str, Any]] = []
        self.drains: list[tuple[float, str]] = []

    def stats(self, window_seconds: int = 3600) -> dict[str, Any]:
        return {"windowSeconds": window_seconds, "done": 3, "failed": 1}

    def recent(self, *, state: str = "", before: datetime | None = None, limit: int = 100,
               room_id: str = "", owner: str = "") -> list[dict[str, Any]]:
        self.recent_calls.append({"state": state, "room_id": room_id, "owner": owner, "limit": limit})
        return [j for j in self.jobs.values() if (not state or j["state"] == state)
                and (not room_id or j.get("meta", {}).get("roomId") == room_id)
                and (not owner or j.get("owner") == owner)][:limit]

    def drain(self, *, seconds: float, actor: str) -> dict[str, Any]:
        self.drains.append((seconds, actor))
        return {"ran": 2, "queuedBefore": 2, "queuedAfter": 0}

    def detail(self, job_id: str) -> dict[str, Any] | None:
        return self.jobs.get(job_id)

    def retry(self, job_id: str, *, actor: str) -> dict[str, Any]:
        if job_id not in self.jobs:
            raise NotFound("Job not found")
        self.jobs[job_id] = {**self.jobs[job_id], "state": "queued", "retriedBy": actor}
        return self.jobs[job_id]

    def settings(self) -> dict[str, Any]:
        return dict(self.queue_settings)

    def update_settings(self, changes: Mapping[str, Any], *, actor: str) -> dict[str, Any]:
        if "slots" in changes and not isinstance(changes["slots"], int):
            raise ValidationFailed("slots must be an integer")
        self.updates.append((dict(changes), actor))
        self.queue_settings.update(changes)
        return dict(self.queue_settings)


class FakeMediaLibrary:
    def __init__(self) -> None:
        self.items = {MEDIA_ID: (MediaRef(id=MEDIA_ID, url=f"/api/v1/media/{MEDIA_ID}", mime_type="image/png",
                                          name="diagram.png", size=len(PNG), scope_kind="exam",
                                          scope_id="12345678900"), PNG)}

    def describe(self, media_ids: list[str]) -> dict[str, MediaRef]:
        return {mid: self.items[mid][0] for mid in media_ids if mid in self.items}

    def delete_scope(self, scope_kind: str, scope_id: str) -> int:
        return 0

    def list_scope(self, scope_kind: str, scope_id: str) -> list[MediaRef]:
        return [ref for ref, _ in self.items.values() if (ref.scope_kind, ref.scope_id) == (scope_kind, scope_id)]

    def read(self, media_id: str) -> MediaContent | None:
        found = self.items.get(media_id)
        return MediaContent(ref=found[0], content=iter([found[1]]), etag="abc") if found else None


def all_fakes() -> dict[type, Any]:
    return {IdentityAdmin: FakeIdentityAdmin(), ExamAdmin: FakeExamAdmin(), MeetingAdmin: FakeMeetingAdmin(),
            JobsAdmin: FakeJobsAdmin(), MediaLibrary: FakeMediaLibrary()}


def console(*, role: str = "super_admin", fakes: Mapping[type, Any] | None = None,
            settings: dict[str, Any] | None = None, env: Mapping[str, str] | None = None) -> Harness:
    return Harness(services=["admin"], env={**admin_env(role), **(env or {})}, fakes=fakes, settings=settings)


class Console:
    """A TestClient signed in to the console that sends the CSRF header on writes."""

    def __init__(self, harness: Harness) -> None:
        self.client = harness.anonymous()
        response = self.client.post("/api/v1/admin/auth/sessions",
                                    json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD})
        assert response.status_code == 201, response.text
        self.csrf = response.json()["csrfToken"]

    def get(self, url: str, **kwargs):
        return self.client.get(url, **kwargs)

    def write(self, method: str, url: str, **kwargs):
        headers = {"X-CSRF-Token": self.csrf, **kwargs.pop("headers", {})}
        return self.client.request(method, url, headers=headers, **kwargs)
