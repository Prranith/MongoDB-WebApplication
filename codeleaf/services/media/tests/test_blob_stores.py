"""Both blob stores honour the BlobStore port identically (Liskov)."""

from __future__ import annotations

from datetime import timedelta
from typing import Iterator
from unittest import mock

import gridfs.synchronous.grid_file as grid_file
import mongomock
import pytest
from mongomock.gridfs import _create_grid_out_cursor
from pymongo.collection import Collection
from pymongo.database import Database

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import PayloadTooLarge
from codeleaf.services.media.domain.model import ByteMeter, Scope, peek, safe_filename
from codeleaf.services.media.infrastructure.blob_store import CHUNK_SIZE, DocumentBlobStore, GridFsBlobStore

CLOCK = FrozenClock()
DATA = bytes(range(256)) * ((CHUNK_SIZE * 2) // 256 + 7)  # spans three GridFS chunks


@pytest.fixture
def mongomock_gridfs() -> Iterator[None]:
    """Lets the gridfs driver accept mongomock objects, for this test only."""
    with mock.patch.object(grid_file, "Database", (Database, mongomock.Database)), \
            mock.patch.object(grid_file, "Collection", (Collection, mongomock.Collection)), \
            mock.patch.object(grid_file, "GridOutCursor", _create_grid_out_cursor):
        yield


@pytest.fixture(params=["document", "gridfs"])
def store(request: pytest.FixtureRequest):
    db = mongomock.MongoClient(tz_aware=True)["codeleaf_media"]
    if request.param == "document":
        return DocumentBlobStore(db, CLOCK)
    request.getfixturevalue("mongomock_gridfs")
    return GridFsBlobStore(db)


def meta(scope_id: str = "s1", expires_in: float = 3600) -> dict:
    return {"scopeKind": "test", "scopeId": scope_id, "mimeType": "image/png",
            "expireAt": CLOCK.now() + timedelta(seconds=expires_in)}


def pieces(data: bytes, size: int = 100_000) -> Iterator[bytes]:
    for i in range(0, len(data), size):
        yield data[i:i + size]


def test_round_trip(store) -> None:
    store.put("a" * 32, "a.png", pieces(DATA), metadata=meta())
    assert b"".join(store.open("a" * 32)) == DATA
    assert store.open("b" * 32) is None


def test_delete_removes_file_and_chunks_and_tolerates_missing(store) -> None:
    store.put("a" * 32, "a.png", pieces(DATA), metadata=meta())
    store.delete("a" * 32)
    store.delete("a" * 32)
    assert store.open("a" * 32) is None
    assert store._chunks.count_documents({}) == 0


def test_scope_and_expiry_queries(store) -> None:
    store.put("a" * 32, "a.png", [DATA[:10]], metadata=meta("s1"))
    store.put("b" * 32, "b.png", [DATA[:10]], metadata=meta("s2", expires_in=-1))
    assert store.ids_in_scope(Scope("test", "s1")) == ["a" * 32]
    assert store.expired_ids(CLOCK.now(), limit=10) == ["b" * 32]


def test_a_failed_write_leaves_no_readable_file(store) -> None:
    def failing() -> Iterator[bytes]:
        yield DATA[:CHUNK_SIZE + 10]
        raise PayloadTooLarge("too big")

    with pytest.raises(PayloadTooLarge):
        store.put("a" * 32, "a.png", failing(), metadata=meta())
    store.delete("a" * 32)  # what MediaWriter does on failure
    assert store.open("a" * 32) is None and store._chunks.count_documents({}) == 0


# Domain helpers -------------------------------------------------------------
def test_byte_meter_counts_hashes_and_caps() -> None:
    meter = ByteMeter(limit=10)
    assert b"".join(meter.wrap([b"abc", b"", b"def"])) == b"abcdef" and meter.size == 6
    with pytest.raises(PayloadTooLarge):
        list(ByteMeter(limit=4).wrap([b"abc", b"def"]))


def test_peek_returns_the_head_and_the_whole_stream() -> None:
    head, stream = peek(iter([b"ab", b"cd", b"ef"]), 3)
    assert head == b"abc" and b"".join(stream) == b"abcdef"


@pytest.mark.parametrize("raw, expected", [("../../x.png", "x.png"), ("C:\\a\\b.gif", "b.gif"), ("", "image"),
                                           ('a"b\x00.png', "ab.png")])
def test_safe_filename(raw: str, expected: str) -> None:
    assert safe_filename(raw) == expected
