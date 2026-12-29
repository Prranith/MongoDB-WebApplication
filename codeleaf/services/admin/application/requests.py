"""Console use cases for the request log: pages of rows, window summaries, failure tables."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from codeleaf.common.errors import ValidationFailed
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.people import AccountNames, user_id_of
from codeleaf.services.admin.application.ports import RequestHistory
from codeleaf.services.admin.domain.timeline import TimePage

REQUEST_TIME_KEYS = ("at",)
FAILURE_HOURS = (1, 6, 24, 72, 168)


class RequestExplorer:
    def __init__(self, requests: RequestHistory, collaborators: Collaborators, names: AccountNames) -> None:
        self._requests = requests
        self._c = collaborators
        self._names = names

    def recent(self, *, limit: int, before: datetime | None = None, before_id: str | None = None,
               subject: str = "", path: str = "", min_status: int | None = None) -> TimePage:
        """Newest first, each row with the account behind it under ``user``.

        The page cursor is ``(at, id)`` so equal timestamps never skip or repeat rows."""
        if path and not path.startswith("/"):
            raise ValidationFailed("path must start with /")
        rows = self._requests.recent(limit=limit + 1, before=before, before_id=before_id if before else None,
                                     subject=subject or None, path=path or None, min_status=min_status)
        rows = self._names.attach(rows, id_of=lambda row: user_id_of(row.get("subject")))
        return TimePage.from_overfetch(rows, limit, REQUEST_TIME_KEYS, id_key="id")

    def summary(self, window_seconds: int) -> dict[str, Any]:
        """Totals, latency, routes and the server-side timeline for the window."""
        return self._requests.summary(window_seconds)

    def failures(self, hours: int) -> dict[str, Any]:
        """Failed requests over ``hours`` by caller and by route; callers that are accounts get
        their name and e-mail when the identity service is enabled."""
        if hours not in FAILURE_HOURS:
            raise ValidationFailed(f"hours must be one of {', '.join(map(str, FAILURE_HOURS))}")
        report = dict(self._requests.failures(hours))
        callers = [dict(row) for row in report.get("byCaller", [])]
        ids = [uid for uid in (user_id_of(str(c.get("subject", ""))) for c in callers) if uid]
        accounts = self._c.identity.query(lambda identity: identity.account_activity(ids), {}) if ids else {}
        for caller in callers:
            account = accounts.get(user_id_of(str(caller.get("subject", ""))))
            caller["userId"] = user_id_of(str(caller.get("subject", ""))) or None
            caller["user"] = {"name": account.name, "email": account.email} if account else None
        report["byCaller"] = callers
        return report
