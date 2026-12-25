from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import pytest
from bson import ObjectId

from codeleaf.common.errors import NotFound
from codeleaf.app.testing import Harness
from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.services.datasets.application.service import BundledDatasetCatalog
from codeleaf.services.datasets.infrastructure.json_source import JsonDirectorySource

BUNDLED = {"elite", "inventory", "orders", "shipments", "users"}


@pytest.fixture
def harness() -> Harness:
    return Harness(services=["datasets"])


def test_lists_bundled_datasets_publicly(harness: Harness) -> None:
    response = harness.anonymous().get("/api/v1/datasets")

    assert response.status_code == 200
    body = response.json()
    assert {item["name"] for item in body["items"]} == BUNDLED
    assert body["total"] == 5
    orders = next(item for item in body["items"] if item["name"] == "orders")
    assert orders["documentCount"] == 160


def test_documents_decode_bson_types(harness: Harness) -> None:
    catalog = harness.container.resolve(DatasetCatalog)
    first = catalog.documents("orders")[0]

    assert isinstance(first["_id"], ObjectId)
    assert isinstance(first["orderDate"], datetime)
    assert first["orderDate"].tzinfo is not None


def test_documents_are_fresh_copies(harness: Harness) -> None:
    catalog = harness.container.resolve(DatasetCatalog)
    docs = catalog.documents("orders")
    docs[0]["items"].clear()
    docs.clear()

    again = catalog.documents("orders")
    assert len(again) == 160
    assert again[0]["items"]


def test_unknown_dataset_is_not_found(harness: Harness) -> None:
    catalog = harness.container.resolve(DatasetCatalog)
    with pytest.raises(NotFound):
        catalog.documents("nope")


class _CountingSource:
    def __init__(self) -> None:
        self.calls = 0

    def load_all(self):
        self.calls += 1
        return {"things": [{"a": 1}]}


def test_source_is_loaded_lazily_and_once() -> None:
    source = _CountingSource()
    catalog = BundledDatasetCatalog(source)
    assert source.calls == 0

    catalog.list()
    catalog.documents("things")
    assert source.calls == 1


def test_directory_source_reads_extended_json_and_skips_bad_files(tmp_path: Path) -> None:
    (tmp_path / "people.json").write_text(json.dumps([{"_id": {"$oid": "603f7e2b9b1d8c2b4c8b0001"}, "n": 1}]))
    (tmp_path / "single.json").write_text(json.dumps({"x": 1}))
    (tmp_path / "broken.json").write_text("{not json")
    (tmp_path / "bad name!.json").write_text("[]")

    loaded = JsonDirectorySource(tmp_path).load_all()

    assert set(loaded) == {"people", "single"}
    assert loaded["people"][0]["_id"] == ObjectId("603f7e2b9b1d8c2b4c8b0001")
    assert loaded["single"] == [{"x": 1}]


def test_data_directory_is_configurable(tmp_path: Path) -> None:
    (tmp_path / "custom.json").write_text("[{\"a\": 1}, {\"a\": 2}]")
    harness = Harness(services=["datasets"], env={"DATASETS_DIR": str(tmp_path)})

    body = harness.client.get("/api/v1/datasets").json()
    assert body["items"] == [{"name": "custom", "documentCount": 2}]
