"""Typed access to environment configuration.

Every service reads its own settings through :class:`Env` into a frozen
dataclass at start-up, so configuration is parsed and validated once and the
rest of the code receives plain typed values (Dependency Inversion: code
depends on a settings object, not on ``os.environ``).
"""

from __future__ import annotations

import os
import secrets
from collections.abc import Mapping
from dataclasses import dataclass, field

#: The session cookie's name unless ``AppSettings.session_cookie_name`` says otherwise.
DEFAULT_SESSION_COOKIE = "codeleaf_session"

_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off"}


class ConfigError(RuntimeError):
    """Raised when required configuration is missing or invalid."""


class Env:
    """Reads and coerces environment variables.

    The source mapping is injectable so tests can pass a plain dict.
    """

    def __init__(self, source: Mapping[str, str] | None = None) -> None:
        self._source = source if source is not None else os.environ

    def raw(self, *names: str) -> str | None:
        """Return the first non-empty value among ``names`` (aliases)."""
        for name in names:
            value = self._source.get(name)
            if value is not None and value.strip() != "":
                return value.strip()
        return None

    def str(self, *names: str, default: str = "") -> str:
        value = self.raw(*names)
        return default if value is None else value

    def required(self, *names: str) -> str:
        value = self.raw(*names)
        if value is None:
            raise ConfigError(f"Missing required setting: {names[0]}")
        return value

    def bool(self, *names: str, default: bool = False) -> bool:
        value = self.raw(*names)
        if value is None:
            return default
        lowered = value.lower()
        if lowered in _TRUE:
            return True
        if lowered in _FALSE:
            return False
        raise ConfigError(f"{names[0]} must be a boolean, got {value!r}")

    def int(self, *names: str, default: int, minimum: int | None = None, maximum: int | None = None) -> int:
        value = self.raw(*names)
        try:
            number = default if value is None else int(value)
        except ValueError as exc:
            raise ConfigError(f"{names[0]} must be an integer, got {value!r}") from exc
        return _clamp(number, minimum, maximum)

    def float(self, *names: str, default: float, minimum: float | None = None,
              maximum: float | None = None) -> float:
        value = self.raw(*names)
        try:
            number = default if value is None else float(value)
        except ValueError as exc:
            raise ConfigError(f"{names[0]} must be a number, got {value!r}") from exc
        return _clamp(number, minimum, maximum)

    def list(self, *names: str, default: tuple[str, ...] = ()) -> tuple[str, ...]:
        value = self.raw(*names)
        if value is None:
            return default
        return tuple(item.strip() for item in value.split(",") if item.strip())


def _clamp(number, minimum, maximum):
    if minimum is not None and number < minimum:
        return minimum
    if maximum is not None and number > maximum:
        return maximum
    return number


@dataclass(frozen=True)
class AppSettings:
    """Settings that belong to the platform rather than to any one service."""

    environment: str = "development"
    secret_key: str = field(default_factory=lambda: secrets.token_hex(32), repr=False)
    mongo_uri: str = field(default="", repr=False)
    cors_origins: tuple[str, ...] = ()
    cookie_secure: bool = False
    json_logs: bool = False
    log_level: str = "INFO"
    enabled_services: tuple[str, ...] = ()
    public_base_url: str = ""
    session_cookie_name: str = DEFAULT_SESSION_COOKIE
    session_ttl_days: int = 14
    rate_limits_enabled: bool = True
    prewarm_runtimes: bool = True

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def is_test(self) -> bool:
        return self.environment == "test"

    @classmethod
    def from_env(cls, env: Env | None = None) -> AppSettings:
        env = env or Env()
        environment = env.str("APP_ENV", default="production" if env.raw("VERCEL") else "development").lower()
        is_production = environment == "production"
        secret = env.raw("CODELEAF_SECRET_KEY", "AUTH_SECRET_KEY")
        if secret is None:
            if is_production:
                # A per-instance random key would silently break every session
                # and signed link across serverless instances.
                raise ConfigError("CODELEAF_SECRET_KEY must be set in production")
            secret = secrets.token_hex(32)
        mongo_uri = env.str("MONGO_URI")
        if is_production and not mongo_uri:
            raise ConfigError("MONGO_URI must be set in production")
        return cls(
            environment=environment,
            secret_key=secret,
            mongo_uri=mongo_uri,
            cors_origins=env.list("CORS_ORIGINS"),
            cookie_secure=env.bool("COOKIE_SECURE", default=is_production),
            json_logs=env.bool("JSON_LOGS", default=is_production),
            log_level=env.str("LOG_LEVEL", default="INFO").upper(),
            enabled_services=env.list("CODELEAF_SERVICES"),
            public_base_url=env.str("PUBLIC_APP_URL", "APP_BASE_URL").rstrip("/"),
            session_ttl_days=env.int("AUTH_SESSION_TTL_DAYS", default=14, minimum=1, maximum=90),
            rate_limits_enabled=env.bool("RATE_LIMITS", default=True),
            prewarm_runtimes=env.bool("CODELEAF_PREWARM", default=environment != "test"),
        )
