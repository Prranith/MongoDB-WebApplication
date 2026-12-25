"""Cursor edge cases over HTTP: broken roster cursors, the last leaderboard page, archive links for lost rooms."""

from __future__ import annotations

import pytest

from codeleaf.common.ids import hmac_hex
from codeleaf.common.pagination import encode_cursor
from codeleaf.services.exam.tests.conftest import MCQ, ExamWorld


@pytest.mark.parametrize("position", [{"sid": "x"}, {"joinedAt": "bad", "sid": "x"}])
def test_a_broken_roster_cursor_is_a_client_error_not_a_crash(world: ExamWorld, position: dict) -> None:
    world.create()
    world.join()
    response = world.mentor.get(world.url(f"/participants?cursor={encode_cursor(position)}"))
    assert response.status_code == 422 and response.json()["error"]["message"] == "Invalid cursor"


def test_the_last_leaderboard_page_has_no_next_cursor(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    sids = [world.join()[1] for _ in range(3)]
    first = world.mentor.get(world.url("/leaderboard?limit=2")).json()
    assert first["hasMore"] is True and first["nextCursor"]
    last = world.mentor.get(world.url(f"/leaderboard?limit=2&cursor={first['nextCursor']}")).json()
    assert len(last["items"]) == 1 and last["hasMore"] is False and last["nextCursor"] is None
    exact = world.mentor.get(world.url("/leaderboard?limit=3")).json()
    assert [r["studentId"] for r in exact["items"]] == [r["studentId"] for r in first["items"] + last["items"]]
    assert exact["hasMore"] is False and exact["nextCursor"] is None and len(sids) == 3


def test_a_valid_link_for_an_unknown_room_is_404_and_a_bad_signature_is_checked_first(world: ExamWorld) -> None:
    anonymous = world.harness.anonymous()
    exp = int(world.clock.timestamp()) + 3600
    room = "99999999999"
    sig = hmac_hex("test-secret", f"exam-archive:{room}:{exp}")
    missing = anonymous.get(f"/api/v1/exams/{room}/archive/download?exp={exp}&sig={sig}")
    assert missing.status_code == 404
    bad = anonymous.get(f"/api/v1/exams/{room}/archive/download?exp={exp}&sig={'0' * 64}")
    assert bad.status_code == 403 and bad.json()["error"]["code"] == "LINK_INVALID"
