"""Automatic deletion of exam and meeting data a day after last use.

Everything a room owns is keyed by its room ID and carries the same
``expireAt`` date:

* ``rooms``                         room settings, questions, datasets, answers
* ``room_members``                  one record per student (profile, score, code)
* ``exam_question_media_metadata``  uploaded question media (index)
* ``exam_question_media.files``     GridFS file records  (``metadata.roomId``)
* ``exam_question_media.chunks``    GridFS file bytes    (via ``files_id``)
* ``exam_question_media_uploads``   unfinished chunked uploads (1 hour)
* ``meeting_rooms``                 meetings

MongoDB TTL indexes delete each record once ``expireAt`` passes, which works
on the Atlas free tier and needs no scheduled job. Using a room moves the
date to "now + RETENTION_SECONDS" for all of its records together, so a room
is deleted as a whole about a day after it was created or last used.
"""

from __future__ import annotations

import os
import threading
import time
from datetime import datetime, timezone
from typing import Optional

RETENTION_SECONDS = max(3600, int(os.getenv("ROOM_RETENTION_SECONDS", str(24 * 60 * 60))))
# Extending expiry touches every record of a room, so it is done at most once
# per interval per room per instance. A room therefore expires between
# RETENTION_SECONDS - TOUCH_INTERVAL and RETENTION_SECONDS after last use.
TOUCH_INTERVAL_SECONDS = max(60, int(os.getenv("ROOM_RETENTION_TOUCH_SECONDS", str(15 * 60))))

MEDIA_BUCKET = "exam_question_media"
MEDIA_META = "exam_question_media_metadata"
MEDIA_UPLOADS = "exam_question_media_uploads"
MEMBERS = os.getenv("EXAM_MEMBERS_COLLECTION", "room_members").strip() or "room_members"
TTL_COLLECTIONS = (
    "rooms", MEMBERS, MEDIA_META, f"{MEDIA_BUCKET}.files", f"{MEDIA_BUCKET}.chunks", MEDIA_UPLOADS, "meeting_rooms",
)

_touched: dict = {}
_lock = threading.Lock()
_indexed: set = set()


def expires_at(base: Optional[float] = None) -> datetime:
    """Expiry date for data used at ``base`` (epoch seconds; default now).

    A real ``datetime`` is required: TTL indexes ignore other types.
    """
    start = time.time() if base is None else float(base)
    return datetime.fromtimestamp(start + RETENTION_SECONDS, tz=timezone.utc)


def ensure_ttl(db) -> None:
    """Create the TTL indexes once per database handle (idempotent)."""
    if db is None or id(db) in _indexed:
        return
    backfill = expires_at()
    for name in TTL_COLLECTIONS:
        try:
            db[name].create_index("expireAt", expireAfterSeconds=0, name="expire_at_ttl")
            # Records written before automatic deletion existed have no expiry
            # and would be kept forever; give them a day from now.
            db[name].update_many({"expireAt": {"$exists": False}}, {"$set": {"expireAt": backfill}})
        except Exception as exc:  # an existing differently-named index is fine
            print(f"TTL index warning for {name}: {exc}")
    _indexed.add(id(db))


def stamp_media(db, file_id, room_id) -> None:
    """Give a freshly stored GridFS file (record and chunks) the room's expiry."""
    expiry = expires_at()
    db[f"{MEDIA_BUCKET}.files"].update_one(
        {"_id": file_id}, {"$set": {"expireAt": expiry, "metadata.roomId": str(room_id)}}
    )
    db[f"{MEDIA_BUCKET}.chunks"].update_many({"files_id": file_id}, {"$set": {"expireAt": expiry}})


def touch_room(db, room_id: str, force: bool = False) -> bool:
    """Push every record of an exam room to "now + RETENTION_SECONDS".

    Returns True when an update was issued (False when throttled).
    """
    room_id = str(room_id or "").strip().upper()
    if db is None or not room_id:
        return False
    now = time.monotonic()
    with _lock:
        last = _touched.get(room_id)
        if not force and last is not None and now - last < TOUCH_INTERVAL_SECONDS:
            return False
        _touched[room_id] = now
    expiry = expires_at()
    try:
        db["rooms"].update_one({"_id": room_id}, {"$set": {"expireAt": expiry}})
        db[MEMBERS].update_many({"room": room_id}, {"$set": {"expireAt": expiry}})
        db[MEDIA_META].update_many({"roomId": room_id}, {"$set": {"expireAt": expiry}})
        files = db[f"{MEDIA_BUCKET}.files"]
        file_ids = [doc["_id"] for doc in files.find({"metadata.roomId": room_id}, {"_id": 1})]
        if file_ids:
            files.update_many({"_id": {"$in": file_ids}}, {"$set": {"expireAt": expiry}})
            db[f"{MEDIA_BUCKET}.chunks"].update_many({"files_id": {"$in": file_ids}}, {"$set": {"expireAt": expiry}})
    except Exception as exc:
        with _lock:
            _touched.pop(room_id, None)  # retry on the next use
        print(f"Retention touch failed for {room_id}: {exc}")
        return False
    return True


def forget(room_id: str) -> None:
    """Drop throttle state for a deleted room."""
    with _lock:
        _touched.pop(str(room_id or "").strip().upper(), None)
