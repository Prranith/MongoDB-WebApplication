"""Who an account id belongs to, for rows that only carry the id (requests, jobs, events, rooms)."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from codeleaf.common.cache import TTLCache
from codeleaf.common.clock import Clock
from codeleaf.contracts.identity import AccountActivity
from codeleaf.services.admin.application.collaborators import Collaborators

NAMES_SECONDS = 300.0
#: How long names that could not be read are not asked for again: a list must not wait for a dead database each time.
RETRY_SECONDS = 10.0
USER_PREFIX = "user:"
_NOBODY = {"name": "", "email": ""}


def user_id_of(subject: Any) -> str:
    """The account id of a ``user:<id>`` subject or job owner, else ''."""
    subject = str(subject or "")
    return subject[len(USER_PREFIX):] if subject.startswith(USER_PREFIX) else ""


class AccountNames:
    """Names and e-mails by account id, remembered for a few minutes; unknown ids have empty ones."""

    def __init__(self, collaborators: Collaborators, clock: Clock) -> None:
        self._c = collaborators
        self._clock = clock
        self._names: TTLCache[dict[str, str]] = TTLCache(NAMES_SECONDS, max_entries=2000, clock=clock)
        self._retry_at = 0.0

    def of(self, user_ids: Iterable[str]) -> dict[str, dict[str, str]]:
        wanted = {i for i in user_ids if i}
        known = {i: self._names.get(i) for i in wanted}
        missing = [i for i, person in known.items() if person is None]
        if missing and self._clock.monotonic() >= self._retry_at:
            found: Mapping[str, AccountActivity] | None = self._c.identity.query(
                lambda identity: identity.account_activity(missing), None)
            if found is None:   # not read, which is not "nobody": nothing is remembered
                self._retry_at = self._clock.monotonic() + RETRY_SECONDS
            for user_id in missing if found is not None else ():
                person = found.get(user_id)
                known[user_id] = {"name": person.name, "email": person.email} if person else dict(_NOBODY)
                self._names.set(user_id, known[user_id])
        return {i: dict(person or _NOBODY) for i, person in known.items()}

    def forget(self, user_id: str) -> None:
        self._names.invalidate(user_id)

    def known(self, user_ids: Iterable[str]) -> dict[str, dict[str, str]]:
        """Like :meth:`of`, only the accounts that exist."""
        return {i: person for i, person in self.of(user_ids).items() if person["email"]}

    def attach(self, rows: Iterable[Mapping[str, Any]], *, id_of: Any, key: str = "user") -> list[dict[str, Any]]:
        """The rows, each with the person it is about under ``key`` (None when it is about nobody known)."""
        rows = [dict(row) for row in rows]
        people = self.known(id_of(row) for row in rows)
        for row in rows:
            row[key] = people.get(id_of(row))
        return rows
