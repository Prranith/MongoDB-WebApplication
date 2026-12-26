"""Wires the datasets service into the platform.

Provides: DatasetCatalog (used by the mongo and SQL playgrounds).
"""

from __future__ import annotations

from codeleaf.common.http.edge_cache import BUNDLED_DATA, EdgeCacheRule
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.services.datasets.api.router import build_router
from codeleaf.services.datasets.application.service import BundledDatasetCatalog
from codeleaf.services.datasets.config import DatasetsConfig
from codeleaf.services.datasets.infrastructure.json_source import JsonDirectorySource


class Module(ServiceModule):
    name = "datasets"
    provides = (DatasetCatalog,)

    def __init__(self) -> None:
        self._catalog: BundledDatasetCatalog | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = DatasetsConfig.from_env(ctx.env)
        self._catalog = BundledDatasetCatalog(JsonDirectorySource(config.data_dir))
        ctx.container.provide(DatasetCatalog, self._catalog)

    def edge_cache(self) -> tuple[EdgeCacheRule, ...]:
        return (EdgeCacheRule(r"/api/v1/datasets", BUNDLED_DATA),)

    def routers(self, ctx: ServiceContext):
        return [build_router(self._catalog)]
