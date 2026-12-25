"""Datasets HTTP API (public: practice data is not personal).

GET /api/v1/datasets   the bundled datasets and their sizes
"""

from __future__ import annotations

from fastapi import APIRouter

from codeleaf.common.http.schema import PageOut
from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.services.datasets.api.schemas import DatasetOut


def build_router(catalog: DatasetCatalog) -> APIRouter:
    router = APIRouter(prefix="/api/v1/datasets", tags=["datasets"])

    @router.get("", response_model=PageOut[DatasetOut])
    def list_datasets() -> PageOut[DatasetOut]:
        items = [DatasetOut.of(info) for info in catalog.list()]
        return PageOut[DatasetOut](items=items, total=len(items))

    return router
