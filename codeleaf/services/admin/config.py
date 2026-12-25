"""Admin settings, parsed once from the environment.

Secrets (the password hash, the Vercel token) are only ever held here and in
the adapters that use them; they are excluded from ``repr`` and never
returned by any endpoint.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from codeleaf.common.config import ConfigError, Env
from codeleaf.services.admin.domain.model import Integration
from codeleaf.services.admin.domain.roles import Role


@dataclass(frozen=True)
class DeploymentConfig:
    environment: str = "local"
    region: str = ""
    url: str = ""
    deployment_id: str = ""
    commit: str = ""
    commit_message: str = ""
    branch: str = ""
    vercel_api_token: str = field(default="", repr=False)
    vercel_project_id: str = ""
    vercel_team_id: str = ""

    @property
    def api_configured(self) -> bool:
        return bool(self.vercel_api_token and self.vercel_project_id)

    @classmethod
    def from_env(cls, env: Env) -> DeploymentConfig:
        return cls(
            environment=env.str("VERCEL_ENV", default="local"),
            region=env.str("VERCEL_REGION"),
            url=env.str("VERCEL_URL"),
            deployment_id=env.str("VERCEL_DEPLOYMENT_ID"),
            commit=env.str("VERCEL_GIT_COMMIT_SHA")[:12],
            commit_message=env.str("VERCEL_GIT_COMMIT_MESSAGE")[:300],
            branch=env.str("VERCEL_GIT_COMMIT_REF"),
            vercel_api_token=env.str("VERCEL_API_TOKEN"),
            vercel_project_id=env.str("VERCEL_PROJECT_ID"),
            vercel_team_id=env.str("VERCEL_TEAM_ID"),
        )


def integrations_from_env(env: Env) -> tuple[Integration, ...]:
    """Which integrations are configured, judged only by variables the services read."""

    def configured(*names: str) -> bool:
        return env.raw(*names) is not None

    return (
        Integration("MongoDB", configured("MONGO_URI"), "all service data"),
        Integration("Upstash Redis", configured("UPSTASH_REDIS_REST_URL"), "usage analytics counters"),
        Integration("Upstash QStash", configured("QSTASH_TOKEN"), "exam timers"),
        Integration("Groq", configured("GROQ_API_KEY"), "AI assistant"),
        Integration("Google Gemini", configured("GEMINI_API_KEY"), "AI assistant fallback"),
        Integration("SMTP e-mail", configured("SMTP_PASSWORD", "GMAIL_SMTP_APP_PASSWORD"),
                    "verification codes and exam results"),
        Integration("Gmail API", configured("GOOGLE_REFRESH_TOKEN"), "e-mail delivery"),
        Integration("Vercel API", configured("VERCEL_API_TOKEN"), "deployment history in the console"),
    )


@dataclass(frozen=True)
class AdminConfig:
    email: str = ""
    password_hash: str = field(default="", repr=False)
    role: Role = Role.SUPER_ADMIN
    session_ttl_seconds: int = 28800
    database: str = "codeleaf_admin"
    deployment: DeploymentConfig = field(default_factory=DeploymentConfig)
    integrations: tuple[Integration, ...] = ()

    @classmethod
    def from_env(cls, env: Env) -> AdminConfig:
        try:
            role = Role.parse(env.str("ADMIN_ROLE", default=Role.SUPER_ADMIN.value))
        except ValueError as exc:
            raise ConfigError(str(exc)) from exc
        return cls(
            email=env.str("ADMIN_EMAIL").lower(),
            password_hash=env.str("ADMIN_PASSWORD_HASH"),
            role=role,
            session_ttl_seconds=env.int("ADMIN_SESSION_TTL_SECONDS", default=28800, minimum=900, maximum=7 * 86400),
            database=env.str("ADMIN_DB_NAME", default="codeleaf_admin"),
            deployment=DeploymentConfig.from_env(env),
            integrations=integrations_from_env(env),
        )
