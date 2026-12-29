"""Small shared helpers: time normalisation, persistence policies, caller identity."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

import mongomock
import pytest
from pymongo import DESCENDING
from pymongo.errors import AutoReconnect, OperationFailure, ServerSelectionTimeoutError

from codeleaf.common.clock import FrozenClock, as_utc, iso
from codeleaf.common.persistence.mongo import LazyIndexes, Outage, is_memory_collection, unacknowledged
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


def test_lazy_indexes_try_an_unreachable_cluster_once_for_everyone_waiting_and_again_later() -> None:
    import threading
    import time

    calls = []

    class Down:
        name = "things"

        def create_index(self, *_args, **_options) -> None:
            calls.append(1)
            time.sleep(0.2)
            raise ServerSelectionTimeoutError("no servers")

    indexes = LazyIndexes(Down(), ttl=True)  # type: ignore[arg-type]
    raised = []

    def ensure() -> None:
        try:
            indexes.ensure()
        except ServerSelectionTimeoutError:
            raised.append(1)

    threads = [threading.Thread(target=ensure) for _ in range(5)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(calls) == len(raised) == 1 and not indexes.done

    time.sleep(0.05)
    ensure()
    assert len(calls) == 2


def _fail(outage: Outage, error: Exception) -> None:
    with pytest.raises(type(error)), outage.watch():
        raise error


def test_an_outage_pauses_the_store_and_lets_one_caller_try_again() -> None:
    clock = FrozenClock()
    outage = Outage(clock)
    for answered_at_once in (OperationFailure("over quota"), AutoReconnect("primary stepped down")):
        _fail(outage, answered_at_once)
        assert not outage.skip()

    _fail(outage, ServerSelectionTimeoutError("no servers"))
    assert outage.skip() and outage.skip()

    clock.advance(Outage.RETRY_SECONDS)
    assert [outage.skip() for _ in range(3)] == [False, True, True]   # one tries, the others still go on without
    with outage.watch():
        pass
    assert not outage.skip()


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
