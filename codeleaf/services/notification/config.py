from __future__ import annotations

from dataclasses import dataclass, field

from codeleaf.common.config import Env


def _unquote(value: str) -> str:
    """Deployment dashboards often keep the quotes a secret was pasted with."""
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
        return value[1:-1].strip()
    return value


@dataclass(frozen=True)
class NotificationConfig:
    database: str = "codeleaf_notification"
    transport: str = ""                    # explicit choice: smtp | gmail_api | console
    dev_mode: bool = False
    sender_email: str = ""
    from_name: str = "CodeLeaf"
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 587
    smtp_password: str = field(default="", repr=False)
    google_client_id: str = ""
    google_client_secret: str = field(default="", repr=False)
    google_refresh_token: str = field(default="", repr=False)
    timeout_seconds: float = 15.0

    @property
    def smtp_configured(self) -> bool:
        return bool(self.smtp_password and self.sender_email)

    @property
    def gmail_api_configured(self) -> bool:
        return bool(self.google_client_id and self.google_client_secret and self.google_refresh_token
                    and self.sender_email)

    @classmethod
    def from_env(cls, env: Env) -> NotificationConfig:
        def secret(*names: str) -> str:
            return _unquote(env.str(*names))

        return cls(
            database=env.str("NOTIFICATION_DB_NAME", default="codeleaf_notification"),
            transport=env.str("MAIL_TRANSPORT").lower(),
            dev_mode=env.bool("AUTH_EMAIL_DEV_MODE", default=False),
            sender_email=secret("GMAIL_SENDER_EMAIL"),
            from_name=env.str("MAIL_FROM_NAME", default="CodeLeaf"),
            smtp_host=secret("GMAIL_SMTP_HOST") or "smtp.gmail.com",
            smtp_port=env.int("GMAIL_SMTP_PORT", default=587, minimum=1, maximum=65535),
            smtp_password=secret("SMTP_PASSWORD", "GMAIL_SMTP_APP_PASSWORD"),
            google_client_id=secret("GOOGLE_CLIENT_ID"),
            google_client_secret=secret("GOOGLE_CLIENT_SECRET"),
            google_refresh_token=secret("GOOGLE_REFRESH_TOKEN"),
        )
