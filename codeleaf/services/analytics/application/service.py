"""Analytics use cases."""

from __future__ import annotations

from collections.abc import Callable

from codeleaf.common.clock import Clock
from codeleaf.common.errors import ValidationFailed
from codeleaf.contracts.events import CollectionSchemaViewed, MongoQueryExecuted
from codeleaf.services.analytics.application.ports import AnalyticsStore, BackgroundExecutor
from codeleaf.services.analytics.domain.model import AnalyticsSnapshot, ClientId, Counter, is_valid_collection_name


class AnalyticsService:
    def __init__(self, store: AnalyticsStore, clock: Clock, *, active_window_seconds: int,
                 background: BackgroundExecutor | None = None) -> None:
        self._store = store
        self._clock = clock
        self._window = active_window_seconds
        self._background = background or _inline

    # Commands from the browser ------------------------------------------
    def record_launch(self, raw_client_id: str) -> AnalyticsSnapshot:
        client = _client(raw_client_id)
        now = self._clock.timestamp()
        self._store.record_visit(client, now)
        return self.summary()

    def heartbeat(self, raw_client_id: str) -> None:
        self._store.mark_active(_client(raw_client_id), self._clock.timestamp())

    # Queries --------------------------------------------------------------
    def summary(self) -> AnalyticsSnapshot:
        return self._store.snapshot(active_since=self._clock.timestamp() - self._window)

    # Reactions to other services' events (off the request path) ---------
    def on_query_executed(self, event: MongoQueryExecuted) -> None:
        self._background(lambda: self._store.increment(Counter.QUERIES))

    def on_schema_viewed(self, event: CollectionSchemaViewed) -> None:
        if not is_valid_collection_name(event.collection):
            return

        def work() -> None:
            self._store.increment(Counter.SCHEMA_VIEWS)
            self._store.increment_collection(event.collection)

        self._background(work)


def _client(raw: str) -> ClientId:
    try:
        return ClientId(raw)
    except ValueError as exc:
        raise ValidationFailed(str(exc)) from exc


def _inline(work: Callable[[], None]) -> None:
    work()

