"""Copy the databases codeleaf/app/placement.py moves off the default cluster onto their own clusters.

    MONGO_URI=... MONGO_URI_EXAM=... MONGO_URI_JOBS=... MONGO_URI_PLATFORM=... \\
        python scripts/mongo_move.py plan     what would move where, with document counts
        python scripts/mongo_move.py copy     copy indexes and documents (only documents the target lacks)
        python scripts/mongo_move.py verify   compare document counts, source vs target

Connection strings come from the environment only (the same variables the app
reads), never from the command line. ``copy`` never deletes or overwrites, so
it can run again after the switch to pick up writes that reached the old
cluster in between. The source copies stay where they are until you drop them,
so unsetting a cluster variable moves the app back.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pymongo import MongoClient  # noqa: E402
from pymongo.errors import BulkWriteError  # noqa: E402

from codeleaf.app.placement import database_routes  # noqa: E402
from codeleaf.common.config import Env  # noqa: E402

BATCH = 500


def _client(uri: str) -> MongoClient:
    return MongoClient(uri, tz_aware=True, serverSelectionTimeoutMS=15000, appname="codeleaf-move")


def _label(uri: str) -> str:
    return uri.split("@", 1)[-1].split("/", 1)[0]  # the host only: never print credentials


def _moves() -> tuple[str, dict[str, str]]:
    source = os.getenv("MONGO_URI", "")
    if not source:
        raise SystemExit("Set MONGO_URI (the cluster the data is on now).")
    routes = {name: uri for name, uri in database_routes(Env()).items() if uri != source}
    if not routes:
        raise SystemExit("No cluster variable is set (MONGO_URI_EXAM, MONGO_URI_JOBS, MONGO_URI_PLATFORM).")
    return source, routes


def plan() -> int:
    source_uri, routes = _moves()
    source = _client(source_uri)
    for name, target in sorted(routes.items()):
        counts = {c: source[name][c].estimated_document_count() for c in source[name].list_collection_names()}
        print(f"{name:24} {_label(source_uri)} -> {_label(target)}  {sum(counts.values())} documents in "
              f"{len(counts)} collections")
    return 0


def copy() -> int:
    source_uri, routes = _moves()
    source = _client(source_uri)
    clients: dict[str, MongoClient] = {}
    for name, target_uri in sorted(routes.items()):
        target = clients.setdefault(target_uri, _client(target_uri))
        for collection in sorted(source[name].list_collection_names()):
            src, dst = source[name][collection], target[name][collection]
            for index, spec in src.index_information().items():
                if index == "_id_":
                    continue
                options = {k: v for k, v in spec.items() if k not in ("key", "v", "ns")}
                dst.create_index(spec["key"], name=index, **options)
            added = 0
            batch: list[dict] = []
            for doc in src.find({}):
                batch.append(doc)
                if len(batch) >= BATCH:
                    added += _insert_missing(dst, batch)
                    batch = []
            if batch:
                added += _insert_missing(dst, batch)
            print(f"{name}.{collection}: +{added} (target now {dst.count_documents({})}, source {src.count_documents({})})")
    return 0


def _insert_missing(collection, docs: list[dict]) -> int:
    try:
        return len(collection.insert_many(docs, ordered=False).inserted_ids)
    except BulkWriteError as error:  # documents already there keep their target version
        duplicates = sum(1 for e in error.details.get("writeErrors", []) if e.get("code") == 11000)
        others = [e for e in error.details.get("writeErrors", []) if e.get("code") != 11000]
        if others:
            raise
        return len(docs) - duplicates


def verify() -> int:
    source_uri, routes = _moves()
    source = _client(source_uri)
    short = 0
    for name, target_uri in sorted(routes.items()):
        target = _client(target_uri)
        for collection in sorted(source[name].list_collection_names()):
            have, want = target[name][collection].count_documents({}), source[name][collection].count_documents({})
            mark = "ok" if have >= want else "MISSING"
            short += mark != "ok"
            print(f"{mark:8} {name}.{collection}: source {want}, target {have}")
    return 1 if short else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("plan", "copy", "verify"))
    return {"plan": plan, "copy": copy, "verify": verify}[parser.parse_args().command]()


if __name__ == "__main__":
    raise SystemExit(main())
