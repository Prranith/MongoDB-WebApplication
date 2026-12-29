"""An administrator takes one participant out of a meeting."""

from __future__ import annotations

import pytest

from codeleaf.app.testing import Harness
from codeleaf.common.errors import NotFound
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.services.meeting.tests.conftest import MeetingClient


@pytest.fixture
def admin(harness: Harness) -> MeetingAdmin:
    return harness.container.resolve(MeetingAdmin)


def test_a_removed_browser_learns_it_and_cannot_rejoin(admin: MeetingAdmin, alice: MeetingClient, bob: MeetingClient,
                                                       room: str) -> None:
    alice.join(room, "p-a")
    bob.join(room, "p-b")
    admin.remove_participant(room, "p-b", actor="root")
    status = bob.status(room, "p-b")
    assert status.status_code == 404 and status.json()["error"]["code"] == "REMOVED_FROM_MEETING"
    assert bob.join(room, "p-b").json()["error"]["code"] == "REMOVED_FROM_MEETING"
    assert bob.join(room, "p-b2").is_success   # only that browser was removed, not the account
    assert alice.status(room, "p-a").json()["isOpen"] is True
    assert [p["peerId"] for p in admin.meeting_detail(room)["participants"]] == ["p-a", "p-b2"]


def test_a_barred_account_cannot_come_back_with_another_browser(admin: MeetingAdmin, alice: MeetingClient,
                                                                bob: MeetingClient, carol: MeetingClient,
                                                                room: str) -> None:
    alice.join(room, "p-a")
    bob.join(room, "p-b")
    admin.remove_participant(room, "p-b", bar_account=True, actor="root")
    assert bob.join(room, "p-b2").json()["error"]["code"] == "REMOVED_FROM_MEETING"
    assert carol.join(room, "p-c").is_success


def test_removing_the_host_leaves_the_meeting_running(admin: MeetingAdmin, alice: MeetingClient, bob: MeetingClient,
                                                      room: str) -> None:
    alice.join(room, "p-a")
    bob.join(room, "p-b")
    admin.remove_participant(room, "p-a", actor="root")
    detail = admin.meeting_detail(room)
    assert detail["isOpen"] is True and [p["isHost"] for p in detail["participants"]] == [True]


def test_unknown_rooms_and_people_are_not_found(admin: MeetingAdmin, alice: MeetingClient, room: str) -> None:
    alice.join(room, "p-a")
    for where, who in ((room, "p-x"), ("99999999999", "p-a")):
        with pytest.raises(NotFound):
            admin.remove_participant(where, who, actor="root")


def test_membership_lasts_after_leaving(admin: MeetingAdmin, alice: MeetingClient, bob: MeetingClient,
                                        room: str) -> None:
    assert admin.is_member(room, "u-alice") and not admin.is_member(room, "u-bob")   # the owner, before joining
    alice.join(room, "p-a")
    bob.join(room, "p-b")
    bob.leave(room, "p-b")
    assert admin.is_member(room, "u-bob") and not admin.is_member(room, "u-carol")
    assert not admin.is_member("99999999999", "u-bob")
