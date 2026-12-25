from __future__ import annotations

from codeleaf.common.http.schema import ApiModel
from codeleaf.contracts.datasets import DatasetInfo


class DatasetOut(ApiModel):
    name: str
    document_count: int

    @classmethod
    def of(cls, info: DatasetInfo) -> "DatasetOut":
        return cls(name=info.name, document_count=info.document_count)
