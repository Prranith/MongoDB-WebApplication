"""Server-side sessions behind an opaque cookie token.

:class:`SessionManager` is also the platform's ``PrincipalResolver``. Lookups
are cached for a few seconds per instance and ``lastSeenAt`` is written at most
once per ``touch_interval``, so an authenticated request normally costs no
database write and at most one read every ``cache_seconds``.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from codeleaf.common.cache import TTLCache
from codeleaf.common.clock import Clock
from codeleaf.common.security import Principal
from codeleaf.services.identity.application.ports import SecretGenerator, SessionRepository, UserRepository
from codeleaf.services.identity.application.tokens import TokenDigests
from codeleaf.services.identity.domain.model import ClientInfo, Session, User

MAX_TOKEN_LENGTH = 512


@dataclass(frozen=True)
class _Resolved:
    principal: Principal
    expires_at: float


class SessionManager:
    """Opens, resolves (cached) and ends sessions. Operators read sessions through ``SessionActivity``."""

    def __init__(self, sessions: SessionRepository, users: UserRepository, secrets: SecretGenerator, clock: Clock,
                 *, ttl: timedelta, cache_seconds: float = 15.0, touch_interval_seconds: float = 300.0) -> None:
        self._sessions = sessions
        self._users = users
        self._secrets = secrets
        self._clock = clock
        self._ttl = ttl
        self._touch_interval = touch_interval_seconds
        self._cache: TTLCache[_Resolved] = TTLCache(cache_seconds, max_entries=4096, clock=clock)

    @property
    def ttl(self) -> timedelta:
        return self._ttl

    def open(self, user: User, client: ClientInfo) -> str:
        """Start a session for ``user`` and return the token for the cookie."""
        token = self._secrets.session_token()
        now = self._clock.now()
        self._sessions.create(Session(id=TokenDigests.session_id(token), user_id=user.id, created_at=now,
                                      last_seen_at=now, expires_at=now + self._ttl, ip=client.ip,
                                      user_agent=client.user_agent))
        return token

    def resolve(self, session_token: str) -> Principal | None:
        if not session_token or len(session_token) > MAX_TOKEN_LENGTH:
            return None
        session_id = TokenDigests.session_id(session_token)
        now = self._clock.timestamp()
        cached = self._cache.get(session_id)
        if cached is not None and cached.expires_at > now:
            return cached.principal
        session = self._sessions.get(session_id)
        if session is None or session.expires_at.timestamp() <= now:
            return None
        user = self._users.get(session.user_id)
        if user is None or not user.can_sign_in:
            self._sessions.delete(session_id)
            return None
        if now - session.last_seen_at.timestamp() >= self._touch_interval:
            self._sessions.touch(session_id, self._clock.now())
        principal = Principal(user_id=user.id, name=user.display_name, email=user.email)
        self._cache.set(session_id, _Resolved(principal, session.expires_at.timestamp()))
        return principal

    def close(self, session_token: str) -> str | None:
        """End one session; returns its user id if it existed."""
        if not session_token or len(session_token) > MAX_TOKEN_LENGTH:
            return None
        session_id = TokenDigests.session_id(session_token)
        self._cache.invalidate(session_id)
        session = self._sessions.delete(session_id)
        return session.user_id if session else None

    def revoke(self, session_id: str) -> bool:
        """End one session by its stored id (an operator's action); False when it is already gone."""
        self._cache.invalidate(session_id)
        return self._sessions.delete(session_id) is not None

    def revoke_user(self, user_id: str, *, keep_token: str | None = None) -> int:
        """End every session of ``user_id`` except the one for ``keep_token``."""
        keep = TokenDigests.session_id(keep_token) if keep_token else None
        revoked = self._sessions.delete_for_user(user_id, keep=keep)
        for session_id in revoked:
            self._cache.invalidate(session_id)
        return len(revoked)
