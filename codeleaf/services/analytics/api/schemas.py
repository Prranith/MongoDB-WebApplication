from __future__ import annotations

from pydantic import Field

from codeleaf.common.http.schema import ApiModel
from codeleaf.services.analytics.domain.model import AnalyticsSnapshot


class ClientIn(ApiModel):
    client_id: str = Field(min_length=8, max_length=64)


class SummaryOut(ApiModel):
    launches: int
    unique_visitors: int
    active_users: int
    queries: int
    schema_views: int
    collection_views: dict[str, int]

    @classmethod
    def of(cls, snapshot: AnalyticsSnapshot) -> "SummaryOut":
        return cls(launches=snapshot.launches, unique_visitors=snapshot.unique_visitors,
                   active_users=snapshot.active_users, queries=snapshot.queries,
                   schema_views=snapshot.schema_views, collection_views=snapshot.collection_views)
