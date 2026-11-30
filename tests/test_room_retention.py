"""Rooms and everything stored under them expire a day after last use."""
from datetime import datetime, timedelta, timezone

import mongomock

from services.shared import retention


def _aware(value):
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def test_ensure_ttl_creates_indexes_and_backfills_old_records():
    db = mongomock.MongoClient().db
    db["rooms"].insert_one({"_id": "MNG-OLD"})
    retention.ensure_ttl(db)

    for name in retention.TTL_COLLECTIONS:
        indexes = db[name].index_information()
        assert "expire_at_ttl" in indexes, name
        assert indexes["expire_at_ttl"].get("expireAfterSeconds") == 0
    expiry = _aware(db["rooms"].find_one({"_id": "MNG-OLD"})["expireAt"])
    remaining = expiry - datetime.now(timezone.utc)
    assert timedelta(hours=23) < remaining <= timedelta(seconds=retention.RETENTION_SECONDS)


def test_touch_room_extends_every_record_of_the_room_and_is_throttled():
    db = mongomock.MongoClient().db
    old = datetime.now(timezone.utc) + timedelta(minutes=5)
    db["rooms"].insert_one({"_id": "MNG-ABC", "expireAt": old})
    db[retention.MEMBERS].insert_one({"_id": "MNG-ABC:s1", "room": "MNG-ABC", "expireAt": old})
    db[retention.MEDIA_META].insert_one({"_id": "m1", "roomId": "MNG-ABC", "expireAt": old})
    db[f"{retention.MEDIA_BUCKET}.files"].insert_one({"_id": "f1", "metadata": {"roomId": "MNG-ABC"}, "expireAt": old})
    db[f"{retention.MEDIA_BUCKET}.chunks"].insert_one({"_id": "c1", "files_id": "f1", "expireAt": old})
    db[retention.MEMBERS].insert_one({"_id": "MNG-ZZZ:s1", "room": "MNG-ZZZ", "expireAt": old})
    retention.forget("MNG-ABC")

    assert retention.touch_room(db, "mng-abc") is True
    assert retention.touch_room(db, "MNG-ABC") is False  # throttled

    threshold = datetime.now(timezone.utc) + timedelta(hours=23)
    for name, doc_id in [
        ("rooms", "MNG-ABC"),
        (retention.MEMBERS, "MNG-ABC:s1"),
        (retention.MEDIA_META, "m1"),
        (f"{retention.MEDIA_BUCKET}.files", "f1"),
        (f"{retention.MEDIA_BUCKET}.chunks", "c1"),
    ]:
        assert _aware(db[name].find_one({"_id": doc_id})["expireAt"]) > threshold, name
    # Other rooms are untouched.
    assert _aware(db[retention.MEMBERS].find_one({"_id": "MNG-ZZZ:s1"})["expireAt"]) < threshold
    retention.forget("MNG-ABC")
