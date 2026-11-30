"""Exam rooms at their 5000-student capacity: storage, ranking, paging, limits."""

import json
import random
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pytest

from api.index import app
from services.exam import room_service
from services.leaderboard.leaderboard_service import LeaderboardService
from services.shared import redis_client
from services.shared.redis_client import redis_cmd, redis_one


_CREATED_ROOMS: list = []


@pytest.fixture
def client():
    app.testing = True
    yield app.test_client()
    # The in-memory test database has no indexes; leaving thousands of member
    # records behind would slow every later test that queries it.
    while _CREATED_ROOMS:
        redis_client.delete_room(_CREATED_ROOMS.pop())


def _create_room(client, title="Scale test"):
    mentor_id = f"mentor-{uuid.uuid4().hex[:6]}"
    res = client.post("/api/exam/room/create", json={"title": title, "mentorId": mentor_id, "timed": False})
    assert res.status_code == 200, res.get_json()
    room_id = res.get_json()["roomId"]
    _CREATED_ROOMS.append(room_id)
    return room_id, mentor_id


def _alpha(i: int) -> str:
    """Letters-only name part (join validation allows letters only)."""
    out = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        out = chr(65 + r) + out
    return out


def _seed_students(room_id: str, count: int, seed: int = 7) -> list:
    """Insert ``count`` member records in one bulk write (fast test setup).

    Documents are built with the same field helper the write path uses, so
    they are exactly what HSET would have stored.
    """
    rng = random.Random(seed)
    students, docs = [], []
    for i in range(count):
        sid = f"s{i:05d}"
        score = rng.choice([0, 10, 20, 30, 40, 50])
        submitted_at = 1_700_000_000 + rng.randint(0, 3600) if score else 0
        participant = {"name": f"Student {_alpha(i)}", "rollNo": f"21A{rng.randint(1, 9999)}", "branch": "CSE", "joinedAt": 1_700_000_000 + i}
        subs = {"q1": json.dumps({"score": score, "submittedAt": submitted_at})} if score else {}
        doc = {"_id": f"{room_id}:{sid}", "room": room_id, "sid": sid}
        doc.update(redis_client._member_set_fields("participant", json.dumps(participant)))
        doc.update(redis_client._member_set_fields("score", str(score)))
        doc.update(redis_client._member_set_fields("submissions", json.dumps(subs)))
        docs.append(doc)
        students.append({"sid": sid, "score": score, "submittedAt": submitted_at, **participant})
    redis_client._members_coll().insert_many(docs)
    redis_client._get_rooms_coll().update_one({"_id": room_id}, {"$set": {"memberCount": count}})
    return students


def test_leaderboard_for_5000_students_is_fast_ranked_and_paged(client):
    room_id, _ = _create_room(client)
    students = _seed_students(room_id, 5000)

    started = time.monotonic()
    board = LeaderboardService.get_room_leaderboard(room_id)["leaderboard"]
    elapsed = time.monotonic() - started
    assert len(board) == 5000
    assert elapsed < 10, f"leaderboard build took {elapsed:.1f}s"

    # Score descending; equal scores ordered by who reached them first.
    for previous, row in zip(board, board[1:]):
        assert previous["totalScore"] >= row["totalScore"]
        if previous["totalScore"] == row["totalScore"] and previous["lastSubmission"] and row["lastSubmission"]:
            assert previous["lastSubmission"] <= row["lastSubmission"]
    # Competition ranking: equal scores share a rank, the next rank skips.
    first_by_score = {}
    for position, row in enumerate(board, start=1):
        first_by_score.setdefault(row["totalScore"], position)
        assert row["rank"] == first_by_score[row["totalScore"]]

    # Pages cover every student exactly once.
    seen, offset = [], 0
    while True:
        page = client.get(f"/api/exam/room/{room_id}/leaderboard?limit=1000&offset={offset}").get_json()
        assert page["status"] == "ok" and page["total"] == 5000
        seen += [row["studentId"] for row in page["leaderboard"]]
        if not page["hasMore"]:
            break
        offset += 1000
    assert len(seen) == len(set(seen)) == 5000

    # Server-side roll-number order and search.
    by_roll = client.get(f"/api/exam/room/{room_id}/leaderboard?limit=1000&sort=roll").get_json()["leaderboard"]
    keys = [LeaderboardService.roll_sort_key(row) for row in by_roll]
    assert keys == sorted(keys)
    target = students[1234]
    found = client.get(f"/api/exam/room/{room_id}/leaderboard?q={target['name'].replace(' ', '%20')}").get_json()
    assert [row["studentId"] for row in found["leaderboard"]] == [target["sid"]]
    assert found["total"] == 1

    # The page size is capped so one request cannot ask for everything.
    capped = client.get(f"/api/exam/room/{room_id}/leaderboard?limit=999999").get_json()
    assert len(capped["leaderboard"]) == 1000 and capped["hasMore"]


def test_room_document_stays_small_with_5000_students(client):
    room_id, _ = _create_room(client)
    _seed_students(room_id, 5000)
    room_doc = redis_client._get_rooms_coll().find_one({"_id": room_id})
    assert not any(str(key).startswith(("participant:", "score:", "submissions:", "kicked:")) for key in room_doc)
    assert len(json.dumps(room_doc, default=str)) < 50_000
    assert redis_client.count_members(room_id) == 5000


def test_joins_never_exceed_room_capacity_under_concurrency(client):
    room_id, _ = _create_room(client)
    capacity = 25
    with patch.object(room_service, "MAX_STUDENTS_PER_ROOM", capacity):
        def join(i):
            return client.post(f"/api/exam/room/{room_id}/join", json={"name": f"Student {_alpha(i)}", "rollNo": f"R{i:04d}", "branch": "CSE"})

        with ThreadPoolExecutor(max_workers=16) as pool:
            responses = list(pool.map(join, range(60)))
    accepted = [r for r in responses if r.status_code == 200]
    rejected = [r for r in responses if r.status_code == 400]
    assert len(accepted) == capacity
    assert len(rejected) == 60 - capacity
    assert all("full" in r.get_json()["error"] for r in rejected)
    assert redis_client.count_members(room_id) == capacity


def test_rejoining_student_keeps_their_seat_when_room_is_full(client):
    room_id, _ = _create_room(client)
    with patch.object(room_service, "MAX_STUDENTS_PER_ROOM", 1):
        first = client.post(f"/api/exam/room/{room_id}/join", json={"name": "Ada Lovelace", "rollNo": "ROLL1", "branch": "CSE"})
        again = client.post(f"/api/exam/room/{room_id}/join", json={"name": "Ada Lovelace", "rollNo": "ROLL1", "branch": "CSE"})
        other = client.post(f"/api/exam/room/{room_id}/join", json={"name": "Alan Turing", "rollNo": "ROLL2", "branch": "CSE"})
    assert first.status_code == 200 and again.status_code == 200
    assert again.get_json()["studentId"] == first.get_json()["studentId"]
    assert other.status_code == 400


def test_legacy_room_layout_is_migrated_on_first_access(client):
    room_id = f"MNG-{uuid.uuid4().hex[:3].upper()}"
    rooms = redis_client._get_rooms_coll()
    rooms.insert_one({
        "_id": room_id, "title": "Legacy", "status": "live", "mentorId": "m1",
        "participant:a1": json.dumps({"name": "Old A", "rollNo": "OLD1"}),
        "score:a1": "20",
        "submissions:a1": json.dumps({"q1": json.dumps({"score": 20, "submittedAt": 1_700_000_100})}),
        "participant:b2": json.dumps({"name": "Old B", "rollNo": "OLD2"}),
        "kicked:b2": "Removed by Mentor",
    })
    redis_client._MIGRATED.discard(room_id)
    _CREATED_ROOMS.append(room_id)

    board = LeaderboardService.get_room_leaderboard(room_id)["leaderboard"]
    by_id = {row["studentId"]: row for row in board}
    assert by_id["a1"]["totalScore"] == 20 and by_id["a1"]["answered"] == 1
    assert by_id["b2"]["isBlocked"] and by_id["b2"]["blockReason"] == "Removed by Mentor"
    migrated = rooms.find_one({"_id": room_id})
    assert migrated["membersV2"] == 1
    assert not any(str(key).startswith(("participant:", "score:", "submissions:", "kicked:")) for key in migrated)
    assert redis_one(["HGET", f"room:{room_id}", "title"]) == "Legacy"


def test_kicked_student_is_told_through_room_and_status_polls(client):
    room_id, mentor_id = _create_room(client)
    joined = client.post(f"/api/exam/room/{room_id}/join", json={"name": "Grace Hopper", "rollNo": "GH1", "branch": "CSE"}).get_json()
    other = client.post(f"/api/exam/room/{room_id}/join", json={"name": "Linus T", "rollNo": "LT1", "branch": "CSE"}).get_json()
    sid = joined["studentId"]
    assert client.delete(f"/api/exam/room/{room_id}/student/{sid}?mentorId={mentor_id}").status_code == 200

    status = client.get(f"/api/exam/room/{room_id}/status?studentId={sid}").get_json()
    room = client.get(f"/api/exam/room/{room_id}?studentId={sid}").get_json()
    assert sid in status["kicked"] and sid in room["kicked"]
    # Another student only learns about themselves, not who was removed.
    other_status = client.get(f"/api/exam/room/{room_id}/status?studentId={other['studentId']}").get_json()
    assert other_status["kicked"] == {}


def test_waiting_room_lists_recent_arrivals_but_reports_full_count(client):
    room_id, _ = _create_room(client)
    _seed_students(room_id, 300)
    room = client.get(f"/api/exam/room/{room_id}?studentId=s00001").get_json()
    assert room["participantCount"] == 300
    assert len(room["participants"]) == room_service.STUDENT_PARTICIPANT_PREVIEW
    # Students never see other students' account ids or proctoring counters.
    assert all(set(p) <= {"studentId", "name", "rollNo", "branch", "section", "joinedAt"} for p in room["participants"])
