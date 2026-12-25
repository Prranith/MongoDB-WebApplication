"""Small shared helpers: time normalisation, persistence policies, caller identity."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

import mongomock
from pymongo import DESCENDING

from codeleaf.common.clock import as_utc, iso
from codeleaf.common.persistence.mongo import LazyIndexes, is_memory_collection, unacknowledged
from codeleaf.common.security import Principal, client_ip_of, known_subject_of, session_token_of


# clock.as_utc -----------------------------------------------------------------
def test_as_utc_reads_naive_values_as_utc_and_keeps_aware_ones() -> None:
    naive = datetime(2026, 1, 2, 3, 4, 5)
    plus_two = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone(timedelta(hours=2)))

    assert as_utc(naive) == naive.replace(tzinfo=UTC)
    assert as_utc(plus_two) is plus_two
    assert as_utc(None) is None
    assert iso(naive) == "2026-01-02T03:04:05Z" and iso(plus_two) == "2026-01-02T01:04:05Z"


# persistence ----------------------------------------------------------------------
def test_unacknowledged_returns_memory_collections_unchanged() -> None:
    collection = mongomock.MongoClient().db.things
    assert is_memory_collection(collection)
    assert unacknowledged(collection) is collection


def test_lazy_indexes_are_created_once() -> None:
    collection = mongomock.MongoClient().db.things
    calls = []
    original = collection.create_index

    def counting(keys, **options):
        calls.append(options.get("name"))
        return original(keys, **options)

    collection.create_index = counting  # type: ignore[method-assign]
    indexes = LazyIndexes(collection, ttl=True, indexes=[([("at", DESCENDING)], {"name": "at_desc"})])

    assert not indexes.done
    indexes.ensure()
    indexes.ensure()

    assert indexes.done and calls == ["expireAt_ttl", "at_desc"]
    assert {"expireAt_ttl", "at_desc"} <= set(collection.index_information())


# security: caller identity over the ASGI scope ---------------------------------------
def test_client_ip_prefers_the_trusted_forwarded_address() -> None:
    assert client_ip_of({"client": ("10.0.0.1", 1), "state": {"client_ip": "1.1.1.1"}}) == "1.1.1.1"
    assert client_ip_of({"client": ("10.0.0.1", 1), "state": {}}) == "10.0.0.1"
    assert client_ip_of({}) == "unknown"


def test_known_subject_uses_a_resolved_principal_only() -> None:
    principal = Principal(user_id="u1", name="U", email="u@example.com")
    assert known_subject_of({"state": {"principal": principal}}) == "user:u1"
    assert known_subject_of({"state": {"principal": None, "client_ip": "1.1.1.1"}}) == "ip:1.1.1.1"


def test_session_token_parsing() -> None:
    def scope(cookie: str) -> dict:
        return {"headers": [(b"cookie", cookie.encode())]}

    assert session_token_of(scope("a=1;  codeleaf_session=tok ;b=2")) == "tok"
    assert session_token_of(scope("other=1"), "codeleaf_session") is None
    assert session_token_of(scope("codeleaf_session="), "codeleaf_session") is None
    assert session_token_of(scope("custom=x"), "custom") == "x"
    assert session_token_of({"headers": []}) is None
