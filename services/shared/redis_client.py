import os
import sys
import json
import time
import pymongo
import mongomock
from pathlib import Path

ROOT = Path(__file__).parent.parent.parent
sys.path.insert(0, str(ROOT))

from services.shared import retention, room_ids  # noqa: E402

# MongoDB Atlas Direct Connection (Bypasses SRV DNS timeouts on Vercel Serverless)
MONGO_URI = os.getenv(
    "MONGO_URI",
    ""
).strip()

_mongo_client = None
_db = None
_rooms = None

def _get_rooms_coll():
    """Lazy singleton to acquire rooms collection with auto-reconnect."""
    global _mongo_client, _db, _rooms
    if _rooms is not None:
        return _rooms
    try:
        if not MONGO_URI:
            # Never fall back to a credential embedded in source. Local
            # development and tests use an in-process Mongo-compatible store;
            # production must provide MONGO_URI through the environment.
            _mongo_client = mongomock.MongoClient()
            _db = _mongo_client["exam_system"]
            _rooms = _db["rooms"]
            retention.ensure_ttl(_db)
            return _rooms
        _mongo_client = pymongo.MongoClient(
            MONGO_URI,
            serverSelectionTimeoutMS=5000,
            connectTimeoutMS=5000,
            socketTimeoutMS=10000,
            maxPoolSize=50,
            retryWrites=True,
            w="majority"
        )
        _db = _mongo_client["exam_system"]
        _rooms = _db["rooms"]
        retention.ensure_ttl(_db)
        return _rooms
    except Exception as e:
        print(f"Warning: Failed to connect to MongoDB Atlas: {e}")
        return None


def get_mongo_client():
    """Return the shared Atlas client for services that need another database."""
    _get_rooms_coll()
    return _mongo_client


def get_auth_db():
    """Return the isolated application-auth database, when Atlas is configured."""
    client = get_mongo_client()
    if client is None:
        return None
    return client[os.getenv("AUTH_DB_NAME", "codeleaf_auth").strip() or "codeleaf_auth"]


def get_exam_db():
    """Return the shared MongoDB database used by exam rooms.

    Exam metadata continues to use the Redis-compatible room helpers above,
    while larger binary question assets are stored in GridFS in this same
    database. Keeping this accessor here avoids exposing the module globals to
    feature services and preserves the existing lazy connection behavior.
    """
    _get_rooms_coll()
    return _db



# ── Storage layout ─────────────────────────────────────────────────────
#
# An exam room is one document in ``rooms`` holding room-level fields
# (title, status, questions, datasets, ...). Per-student state lives in
# ``room_members``: one small document per student with the participant
# record, score, submissions and kick reason. Keeping students out of the
# room document is what lets a room hold thousands of students: MongoDB
# documents are capped at 16 MB, and every room read used to load every
# student's code.
#
# The Redis-style helpers below keep their historical interface: callers
# still write ``HSET room:R participant:S ...``; fields with a member prefix
# are routed to the student's document transparently.

MEMBERS_COLLECTION = os.getenv("EXAM_MEMBERS_COLLECTION", "room_members").strip() or "room_members"
MEMBER_PREFIXES = {
    "participant:": "participant",
    "score:": "score",
    "submissions:": "submissions",
    "kicked:": "kicked",
}
_MIGRATED: set = set()
_INDEXED: set = set()


def _room_id(key: str) -> str:
    return room_ids.normalize(str(key).replace("room:", ""))


def _members_coll():
    rooms = _get_rooms_coll()
    if rooms is None:
        return None
    coll = rooms.database[MEMBERS_COLLECTION]
    marker = id(coll.database)
    if marker not in _INDEXED:
        try:
            coll.create_index([("room", 1), ("score", -1), ("subLast", 1)], name="room_rank")
            coll.create_index([("room", 1), ("rollNo", 1)], name="room_roll")
            coll.create_index([("room", 1), ("accountId", 1)], name="room_account")
            coll.create_index([("room", 1), ("kicked", 1)], name="room_kicked")
        except Exception as e:
            print(f"MongoDB index warning: {e}")
        _INDEXED.add(marker)
    return coll


def _split_member_field(field: str):
    """Return (kind, student_id) for a member field, else None."""
    for prefix, kind in MEMBER_PREFIXES.items():
        if field.startswith(prefix):
            return kind, field[len(prefix):]
    return None


def _number(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _submission_summary(raw) -> dict:
    """Answered / correct / last-submission time, stored next to the code so
    the leaderboard never has to load submissions."""
    try:
        subs = json.loads(raw) if isinstance(raw, str) else (raw or {})
    except (TypeError, ValueError):
        subs = {}
    answered = correct = last = 0
    if isinstance(subs, dict):
        answered = len(subs)
        for value in subs.values():
            try:
                sub = json.loads(value) if isinstance(value, str) else value
            except (TypeError, ValueError):
                continue
            if not isinstance(sub, dict):
                continue
            if _number(sub.get("score", 0)) > 0:
                correct += 1
            submitted = _number(sub.get("submittedAt", 0))
            if submitted > last:
                last = submitted
    return {"subAnswered": answered, "subCorrect": correct, "subLast": int(last)}


def _member_set_fields(kind: str, value) -> dict:
    """Document fields to $set for one member field write."""
    if kind == "participant":
        try:
            parsed = json.loads(value) if isinstance(value, str) else (value or {})
        except (TypeError, ValueError):
            parsed = {}
        if not isinstance(parsed, dict):
            parsed = {}
        raw = value if isinstance(value, str) else json.dumps(parsed)
        return {
            "participant": raw,
            "rollNo": str(parsed.get("rollNo") or "").strip().upper(),
            "accountId": str(parsed.get("accountId") or ""),
            "finished": bool(parsed.get("finished")),
        }
    if kind == "score":
        return {"scoreRaw": str(value), "score": _number(value)}
    if kind == "submissions":
        raw = value if isinstance(value, str) else json.dumps(value or {})
        return {"submissions": raw, **_submission_summary(raw)}
    if kind == "kicked":
        return {"kicked": str(value)}
    return {}


def _member_unset_fields(kind: str) -> dict:
    return {
        "participant": {"participant": "", "rollNo": "", "accountId": "", "finished": ""},
        "score": {"scoreRaw": "", "score": ""},
        "submissions": {"submissions": "", "subAnswered": "", "subCorrect": "", "subLast": ""},
        "kicked": {"kicked": ""},
    }.get(kind, {})


def _member_value(doc: dict, kind: str):
    """Value in the historical string form callers expect."""
    if not doc:
        return None
    return {
        "participant": doc.get("participant"),
        "score": doc.get("scoreRaw"),
        "submissions": doc.get("submissions"),
        "kicked": doc.get("kicked"),
    }.get(kind)


def _member_projection(kind: str) -> dict:
    return {
        "participant": {"participant": 1},
        "score": {"scoreRaw": 1},
        "submissions": {"submissions": 1},
        "kicked": {"kicked": 1},
    }.get(kind, {})


def _ensure_migrated(room_id: str) -> None:
    """Move a legacy room's per-student fields into ``room_members`` (once).

    Rooms created before this layout stored ``participant:S``, ``score:S``,
    ``submissions:S`` and ``kicked:S`` inside the room document. The move is
    idempotent and never overwrites a value already written to the new
    layout, so concurrent instances can run it safely.
    """
    if room_id in _MIGRATED:
        return
    rooms = _get_rooms_coll()
    members = _members_coll()
    if rooms is None or members is None:
        return
    try:
        flag = rooms.find_one({"_id": room_id}, {"membersV2": 1})
    except Exception as e:
        print(f"MongoDB read error: {e}")
        return
    if flag is None:
        return  # room does not exist (yet)
    if flag.get("membersV2"):
        _MIGRATED.add(room_id)
        return
    doc = rooms.find_one({"_id": room_id}) or {}
    per_student: dict = {}
    unset = {}
    for key, value in doc.items():
        parsed = _split_member_field(str(key))
        if parsed:
            kind, sid = parsed
            per_student.setdefault(sid, {})[kind] = value
            unset[key] = ""
    # Very old rooms kept JSON blobs instead of per-student fields.
    for blob, kind in (("participants", "participant"), ("leaderboard", "score"), ("kicked", "kicked")):
        if blob not in doc:
            continue
        try:
            parsed_blob = json.loads(doc[blob]) if isinstance(doc[blob], str) else doc[blob]
        except (TypeError, ValueError):
            parsed_blob = None
        if isinstance(parsed_blob, list) and kind == "kicked":
            parsed_blob = {sid: "Removed by Mentor" for sid in parsed_blob}
        if isinstance(parsed_blob, dict):
            for sid, value in parsed_blob.items():
                per_student.setdefault(str(sid), {}).setdefault(kind, value)
            unset[blob] = ""
    for sid, fields in per_student.items():
        member_id = f"{room_id}:{sid}"
        members.update_one({"_id": member_id}, {"$setOnInsert": {"room": room_id, "sid": sid, "expireAt": retention.room_expires_at(_db, room_id)}}, upsert=True)
        for kind, value in fields.items():
            if isinstance(value, (dict, list)) and kind != "submissions":
                value = json.dumps(value)
            marker = {"participant": "participant", "score": "scoreRaw", "submissions": "submissions", "kicked": "kicked"}[kind]
            members.update_one(
                {"_id": member_id, marker: {"$exists": False}},
                {"$set": _member_set_fields(kind, value)},
            )
    participant_count = sum(1 for fields in per_student.values() if "participant" in fields)
    update = {"$set": {"membersV2": 1, "memberCount": participant_count}}
    if unset:
        update["$unset"] = unset
    rooms.update_one({"_id": room_id}, update)
    _MIGRATED.add(room_id)


def _get_room_doc(room_id: str, fields=None) -> dict:
    """Fetch room-level fields (only ``fields`` when given)."""
    coll = _get_rooms_coll()
    if coll is None:
        return {}
    try:
        clean_id = _room_id(room_id)
        projection = {str(f): 1 for f in fields} if fields else None
        doc = coll.find_one({"_id": clean_id}, projection) or {}
        doc.pop("_id", None)
        doc.pop("expireAt", None)  # storage-only retention field
        return doc
    except Exception as e:
        print(f"MongoDB read error: {e}")
        return {}


def _get_member(room_id: str, sid: str, projection=None) -> dict:
    _ensure_migrated(room_id)
    members = _members_coll()
    if members is None:
        return {}
    try:
        return members.find_one({"_id": f"{room_id}:{sid}"}, projection) or {}
    except Exception as e:
        print(f"MongoDB member read error: {e}")
        return {}


def _write_members(room_id: str, sets: dict, unsets: dict) -> None:
    members = _members_coll()
    if members is None:
        return
    for sid in set(sets) | set(unsets):
        update = {"$setOnInsert": {"room": room_id, "sid": sid, "expireAt": retention.room_expires_at(_db, room_id)}, "$set": {"updatedAt": int(time.time())}}
        if sets.get(sid):
            update["$set"].update(sets[sid])
        if unsets.get(sid):
            update["$unset"] = unsets[sid]
        members.update_one({"_id": f"{room_id}:{sid}"}, update, upsert=True)


def _touch(key) -> None:
    """Extend the expiry of the room behind a ``room:<ID>`` key."""
    key = str(key or "")
    if key.startswith("room:") and _db is not None:
        retention.touch_room(_db, _room_id(key))


def redis_cmd(commands: list) -> list | None:
    """Execute write operations (Redis-style) against MongoDB."""
    coll = _get_rooms_coll()
    results = []
    for cmd in commands:
        if not cmd or not isinstance(cmd, list):
            results.append(None)
            continue

        op = cmd[0].upper()
        if op in {"HSET", "HDEL", "HSETNX"} and len(cmd) > 1:
            _touch(cmd[1])
        if op == "HSET":
            if len(cmd) < 3:
                results.append(None)
                continue
            room_id = _room_id(cmd[1])
            room_fields, member_sets = {}, {}
            for i in range(2, len(cmd) - 1, 2):
                field, value = str(cmd[i]), cmd[i + 1]
                parsed = _split_member_field(field)
                if parsed:
                    kind, sid = parsed
                    member_sets.setdefault(sid, {}).update(_member_set_fields(kind, value))
                else:
                    room_fields[field] = value
            written = 0
            try:
                if member_sets:
                    _ensure_migrated(room_id)
                    _write_members(room_id, member_sets, {})
                    written += sum(1 for i in range(2, len(cmd) - 1, 2) if _split_member_field(str(cmd[i])))
                if room_fields and coll is not None:
                    coll.update_one({"_id": room_id}, {"$set": room_fields}, upsert=False)
                    written += len(room_fields)
            except Exception as e:
                print(f"MongoDB write error: {e}")
            results.append(written)

        elif op == "HDEL":
            if len(cmd) < 3:
                results.append(None)
                continue
            room_id = _room_id(cmd[1])
            room_unset, member_unsets = {}, {}
            for field in cmd[2:]:
                parsed = _split_member_field(str(field))
                if parsed:
                    kind, sid = parsed
                    member_unsets.setdefault(sid, {}).update(_member_unset_fields(kind))
                else:
                    room_unset[str(field)] = ""
            try:
                if member_unsets:
                    _ensure_migrated(room_id)
                    members = _members_coll()
                    if members is not None:
                        for sid, unset in member_unsets.items():
                            members.update_one({"_id": f"{room_id}:{sid}"}, {"$unset": unset})
                if room_unset and coll is not None:
                    coll.update_one({"_id": room_id}, {"$unset": room_unset})
                results.append(len(cmd) - 2)
            except Exception as e:
                print(f"MongoDB unset error: {e}")
                results.append(0)

        elif op == "HSETNX":
            if len(cmd) < 4:
                results.append(None)
                continue
            room_id = _room_id(cmd[1])
            field, value = str(cmd[2]), cmd[3]
            parsed = _split_member_field(field)
            try:
                if parsed:
                    kind, sid = parsed
                    if _member_value(_get_member(room_id, sid, _member_projection(kind)), kind) is not None:
                        results.append(0)
                        continue
                    _write_members(room_id, {sid: _member_set_fields(kind, value)}, {})
                    results.append(1)
                elif coll is not None:
                    # Atomic: only the first writer of the field succeeds.
                    res = coll.update_one({"_id": room_id, field: {"$exists": False}}, {"$set": {field: value}})
                    if res.matched_count == 0 and coll.count_documents({"_id": room_id}, limit=1) == 0:
                        coll.update_one({"_id": room_id, field: {"$exists": False}}, {"$set": {field: value}})
                        results.append(1)
                    else:
                        results.append(1 if res.modified_count else 0)
                else:
                    results.append(0)
            except Exception:
                results.append(0)

        elif op == "HINCRBY":
            # Atomic counter on a room field; returns the new value (None if the room is gone).
            if len(cmd) < 4 or coll is None:
                results.append(None)
                continue
            try:
                doc = coll.find_one_and_update(
                    {"_id": _room_id(cmd[1])}, {"$inc": {str(cmd[2]): int(cmd[3])}},
                    upsert=False, return_document=pymongo.ReturnDocument.AFTER, projection={str(cmd[2]): 1},
                )
                results.append(int((doc or {}).get(str(cmd[2]), 0)) if doc else None)
            except Exception:
                results.append(None)

        elif op == "EXISTS":
            results.append(1 if room_exists(cmd[1]) else 0)

        elif op == "DEL":
            results.append(delete_room(cmd[1]))

        elif op == "EXPIRE":
            # MongoDB documents are persistently stored.
            results.append(1)

        else:
            results.append(None)

    return results


def room_exists(room_id: str) -> bool:
    coll = _get_rooms_coll()
    if coll is None:
        return False
    try:
        return coll.count_documents({"_id": _room_id(room_id)}, limit=1) > 0
    except Exception:
        return False


def delete_room(room_id: str) -> int:
    room_id = _room_id(room_id)
    coll = _get_rooms_coll()
    if coll is None:
        return 0
    members = _members_coll()
    if members is not None:
        members.delete_many({"room": room_id})
    res = coll.delete_one({"_id": room_id})
    _MIGRATED.discard(room_id)
    retention.forget(room_id)
    return res.deleted_count


def create_room_document(room_id: str, fields: dict) -> bool:
    """Atomically create a room document; return False when its ID is taken."""
    coll = _get_rooms_coll()
    if coll is None:
        raise RuntimeError("Room database is unavailable")
    floor = retention.schedule_floor(fields.get("scheduledStartAt"), fields.get("duration"))
    document = {
        "_id": room_ids.normalize(room_id), **fields, "membersV2": 1, "memberCount": 0,
        "expireAt": retention.expires_at(max(time.time(), floor)),
    }
    try:
        coll.insert_one(document)
    except pymongo.errors.DuplicateKeyError:
        return False
    _MIGRATED.add(document["_id"])
    return True


def start_room_if_due(room_id: str, now: int | None = None) -> int | None:
    """Start a scheduled exam once its time has come (atomic, idempotent).

    Only a waiting room whose schedule is due and whose paper was prepared
    (``scheduleReady``) switches to live; concurrent callers race on a single
    conditional update, so it happens exactly once. ``startedAt`` is the
    scheduled time, so a timed exam ends at schedule + duration however late
    the first poll arrives. Returns the start time when this call started it.
    """
    coll = _get_rooms_coll()
    if coll is None:
        return None
    now = int(now if now is not None else time.time())
    clean_id = _room_id(room_id)
    doc = coll.find_one({"_id": clean_id}, {"status": 1, "scheduledStartAt": 1, "scheduleReady": 1}) or {}
    try:
        scheduled = int(float(doc.get("scheduledStartAt") or 0))
    except (TypeError, ValueError):
        scheduled = 0
    if (doc.get("status") or "waiting") != "waiting" or not scheduled or scheduled > now or str(doc.get("scheduleReady") or "") != "1":
        return None
    result = coll.update_one(
        {"_id": clean_id, "status": {"$in": ["waiting", None]}, "scheduledStartAt": doc.get("scheduledStartAt"), "scheduleReady": "1"},
        {"$set": {"status": "live", "startedAt": str(scheduled), "autoStarted": "1"}},
    )
    return scheduled if result.modified_count == 1 else None


def start_room_now(room_id: str, now: int, clear_schedule: bool = False):
    """Atomically switch a waiting room to live. Returns ``(started, started_at)``.

    The conditional update makes a manual Start race-safe against the
    scheduled auto-start: exactly one of them wins, and the loser reports the
    start time that was recorded.
    """
    coll = _get_rooms_coll()
    if coll is None:
        raise RuntimeError("Room database is unavailable")
    clean_id = _room_id(room_id)
    update = {"$set": {"status": "live", "startedAt": str(int(now))}}
    if clear_schedule:
        update["$unset"] = {"scheduledStartAt": "", "scheduleReady": ""}
    result = coll.update_one({"_id": clean_id, "status": {"$in": ["waiting", None]}}, update)
    if result.modified_count == 1:
        return True, int(now)
    doc = coll.find_one({"_id": clean_id}, {"startedAt": 1}) or {}
    try:
        return False, int(float(doc.get("startedAt") or now))
    except (TypeError, ValueError):
        return False, int(now)


def update_participant_if_not_finished(room_id: str, student_id: str, participant: dict) -> str:
    """OCC guard for the final exam transition.

    The conditional update means two Vercel instances can receive the final
    request concurrently without one overwriting a newer participant state.
    "already_finished" is a successful idempotent replay; "updated" is the
    first writer; "missing" lets the route return the normal 404.
    """
    room_id = _room_id(room_id)
    current = _get_member(room_id, student_id, {"participant": 1})
    raw = current.get("participant")
    if raw is None:
        return "missing"
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        parsed = {}
    if parsed.get("finished"):
        return "already_finished"
    members = _members_coll()
    result = members.update_one(
        {"_id": f"{room_id}:{student_id}", "participant": raw},
        {"$set": {**_member_set_fields("participant", json.dumps(participant)), "updatedAt": int(time.time())}},
    )
    return "updated" if result.modified_count else "already_finished"


def redis_one(command: list):
    """Execute a single (Redis-style) read or write against MongoDB."""
    if not command or not isinstance(command, list):
        return None

    op = command[0].upper()
    if op in {"HGET", "HMGET", "HEXISTS", "HGETALL"} and len(command) > 1:
        _touch(command[1])
    if op in {"HGET", "HMGET", "HEXISTS"}:
        room_id = _room_id(command[1])
        fields = [str(f) for f in command[2:]]
        room_fields = [f for f in fields if not _split_member_field(f)]
        room_doc = _get_room_doc(room_id, room_fields) if room_fields else {}
        member_cache: dict = {}
        values = []
        for field in fields:
            parsed = _split_member_field(field)
            if parsed:
                kind, sid = parsed
                if sid not in member_cache:
                    member_cache[sid] = _get_member(room_id, sid, {"participant": 1, "scoreRaw": 1, "submissions": 1, "kicked": 1}) if len(fields) > 1 else _get_member(room_id, sid, _member_projection(kind))
                values.append(_member_value(member_cache[sid], kind))
            else:
                values.append(room_doc.get(field))
        if op == "HGET":
            return values[0] if values else None
        if op == "HEXISTS":
            return 1 if values and values[0] is not None else 0
        return values

    if op == "HGETALL":
        return _get_room_doc(_room_id(command[1]))

    if op == "EXISTS":
        return 1 if room_exists(command[1]) else 0

    if op == "DEL":
        return delete_room(command[1])

    res = redis_cmd([command])
    return res[0] if res else None


def hgetall(key: str) -> dict:
    """Room-level fields of a room (per-student data is not included)."""
    return _get_room_doc(_room_id(key))


def room_key(room_id: str) -> str:
    return f"room:{room_id}"


# ── Per-student queries ─────────────────────────────────────────────────

def _members_query(room_id: str, query: dict, projection: dict):
    room_id = _room_id(room_id)
    _ensure_migrated(room_id)
    members = _members_coll()
    if members is None:
        return []
    try:
        return list(members.find({"room": room_id, **query}, projection))
    except Exception as e:
        print(f"MongoDB member query error: {e}")
        return []


def get_room_participants(room_id: str) -> dict:
    """{studentId: participant JSON} for every student in the room."""
    docs = _members_query(room_id, {"participant": {"$exists": True}}, {"sid": 1, "participant": 1})
    return {doc["sid"]: doc["participant"] for doc in docs}


def get_room_leaderboard_dict(room_id: str) -> dict:
    """{studentId: score} for students that have a score."""
    docs = _members_query(room_id, {"scoreRaw": {"$exists": True}}, {"sid": 1, "scoreRaw": 1})
    out = {}
    for doc in docs:
        raw = doc.get("scoreRaw")
        try:
            out[doc["sid"]] = float(raw) if "." in str(raw) else int(raw)
        except (TypeError, ValueError):
            out[doc["sid"]] = 0
    return out


def get_room_kicked_dict(room_id: str) -> dict:
    """{studentId: reason} for removed or blocked students."""
    docs = _members_query(room_id, {"kicked": {"$exists": True}}, {"sid": 1, "kicked": 1})
    return {doc["sid"]: doc["kicked"] for doc in docs}


def get_participant(room_id: str, student_id: str):
    """One student's participant JSON (single indexed read)."""
    return _get_member(_room_id(room_id), str(student_id), {"participant": 1}).get("participant")


def get_kick_reason(room_id: str, student_id: str):
    """The student's kick/block reason, or None (single indexed read)."""
    return _get_member(_room_id(room_id), str(student_id), {"kicked": 1}).get("kicked")


def find_member(room_id: str, *, roll_no: str = "", account_id: str = "") -> list:
    """Students matching a roll number or account (indexed lookups)."""
    found = {}
    projection = {"sid": 1, "participant": 1, "kicked": 1}
    if roll_no:
        for doc in _members_query(room_id, {"rollNo": str(roll_no).strip().upper()}, projection):
            found[doc["sid"]] = doc
    if account_id:
        for doc in _members_query(room_id, {"accountId": str(account_id)}, projection):
            found[doc["sid"]] = doc
    return list(found.values())


def count_members(room_id: str) -> int:
    room_id = _room_id(room_id)
    _ensure_migrated(room_id)
    members = _members_coll()
    if members is None:
        return 0
    return members.count_documents({"room": room_id, "participant": {"$exists": True}})


def reserve_member_slot(room_id: str, capacity: int) -> bool:
    """Atomically take one of the room's ``capacity`` seats."""
    room_id = _room_id(room_id)
    _ensure_migrated(room_id)
    coll = _get_rooms_coll()
    if coll is None:
        return False
    if coll.find_one({"_id": room_id, "memberCount": {"$exists": False}}, {"_id": 1}):
        coll.update_one({"_id": room_id, "memberCount": {"$exists": False}}, {"$set": {"memberCount": count_members(room_id)}})
    res = coll.update_one({"_id": room_id, "memberCount": {"$lt": int(capacity)}}, {"$inc": {"memberCount": 1}})
    return res.modified_count == 1


def release_member_slot(room_id: str) -> None:
    coll = _get_rooms_coll()
    if coll is not None:
        coll.update_one({"_id": _room_id(room_id), "memberCount": {"$gt": 0}}, {"$inc": {"memberCount": -1}})


def kicked_member_rows(room_id: str) -> list:
    """Records of removed or blocked students only (uses the room_kicked index)."""
    return _members_query(room_id, {"kicked": {"$exists": True}}, {"sid": 1, "participant": 1, "kicked": 1})


def list_member_rows(room_id: str, include_submissions: bool = False) -> list:
    """Compact per-student rows for leaderboards and archives (one query)."""
    projection = {"sid": 1, "participant": 1, "score": 1, "scoreRaw": 1, "kicked": 1,
                  "subAnswered": 1, "subCorrect": 1, "subLast": 1}
    if include_submissions:
        projection["submissions"] = 1
    return _members_query(room_id, {}, projection)
