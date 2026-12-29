"""The switches' state: live on every instance, open when unreadable, cached, and public without secrets."""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest

from codeleaf.app.placement import PLATFORM_DB
from codeleaf.app.testing import Harness
from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.common.live_settings import LiveSettings
from codeleaf.contracts.platform import PlatformControls
from codeleaf.services.platform_controls.application.controls import ControlPanel
from codeleaf.services.platform_controls.config import PlatformControlsConfig
from codeleaf.services.platform_controls.domain.model import parse_state

ACTOR = "root@example.com"
STATUS = "/api/v1/platform/status"


class CountingStore:
    def __init__(self) -> None:
        self.doc: dict = {}
        self.reads = 0
        self.fail = False

    def overrides(self) -> dict:
        self.reads += 1
        if self.fail:
            raise ConnectionError("database down")
        return dict(self.doc)

    def update(self, changes: dict, *, actor: str = "") -> dict:
        self.doc.update(changes)
        return self.doc


def test_the_settings_live_in_the_platform_database() -> None:
    assert PlatformControlsConfig().database == PLATFORM_DB


def test_the_state_is_read_at_most_once_per_refresh() -> None:
    clock, store = FrozenClock(), CountingStore()
    panel = ControlPanel(store, clock, refresh_seconds=10)
    assert panel.is_stale()
    for _ in range(50):
        panel.state()
    assert store.reads == 1 and not panel.is_stale()
    clock.advance(10)
    panel.state()
    assert store.reads == 2


class SlowStore(CountingStore):
    """A read lasts until the test lets it end."""

    def __init__(self) -> None:
        super().__init__()
        self.reading, self.go_on = threading.Event(), threading.Event()

    def overrides(self) -> dict:
        doc = super().overrides()
        self.reading.set()
        assert self.go_on.wait(5)
        return doc


def test_one_caller_reads_while_the_others_go_on_with_the_last_state() -> None:
    clock, store = FrozenClock(), SlowStore()
    store.doc = {"maintenance": {"enabled": True}}
    store.go_on.set()
    panel = ControlPanel(store, clock, refresh_seconds=10)
    assert panel.state().maintenance.enabled
    clock.advance(10)
    store.doc = {}
    store.reading.clear()
    store.go_on.clear()
    with ThreadPoolExecutor(1) as pool:
        refreshed = pool.submit(panel.state)
        assert store.reading.wait(5)
        assert all(panel.state().maintenance.enabled for _ in range(20)) and store.reads == 2
        store.go_on.set()
        assert not refreshed.result().maintenance.enabled
    assert not panel.state().maintenance.enabled and store.reads == 2


def test_the_first_requests_of_an_instance_share_one_read_and_do_not_wait_for_ever(monkeypatch) -> None:
    store = SlowStore()
    store.doc = {"maintenance": {"enabled": True}}
    panel = ControlPanel(store, FrozenClock())
    with ThreadPoolExecutor(4) as pool:
        waiting = [pool.submit(panel.state) for _ in range(3)]
        assert store.reading.wait(5)
        monkeypatch.setattr(ControlPanel, "FIRST_READ_SECONDS", 0.01)
        assert not panel.state().maintenance.enabled   # unknown for too long: everything is on
        store.go_on.set()
        assert all(state.result().maintenance.enabled for state in waiting) and store.reads == 1


def test_an_unreadable_or_broken_settings_document_leaves_everything_on() -> None:
    store = CountingStore()
    store.fail = True
    panel = ControlPanel(store, FrozenClock())
    assert panel.state().blocks() == [] and not panel.state().maintenance.enabled
    assert store.reads == 1   # a failing database is not asked again on every request
    for doc in ({"features": "x", "maintenance": 7, "announcement": []},
                {"features": {"signup": "off", "nope": {"enabled": False}, "signin": {"enabled": "false"}},
                 "maintenance": {"enabled": "yes"}, "announcement": {"text": 5}}):
        state = parse_state(doc)
        assert state.blocks() == [] and not state.maintenance.enabled and state.announcement is None


def test_a_change_reaches_another_instance_within_the_refresh_time() -> None:
    harness = Harness(["platform_controls"])
    config = PlatformControlsConfig()
    here = harness.container.resolve(PlatformControls)
    there = ControlPanel(LiveSettings(harness.mongo.database(config.database)[config.collection], config.document,
                                      refresh_seconds=0, clock=harness.clock), harness.clock)
    assert there.state().blocks() == []
    before, after = here.set_feature("signup", enabled=False, message=" Later \n please ", actor=ACTOR)
    assert before == {"enabled": True, "message": ""} and after == {"enabled": False, "message": "Later please"}
    here.set_feature("assistant", enabled=False, message="", actor=ACTOR)   # changes do not overwrite each other
    harness.clock.advance(config.refresh_seconds)
    assert [b.feature for b in there.state().blocks()] == ["signup", "assistant"]


def test_status_shows_what_is_off_and_is_shared_at_the_edge() -> None:
    harness = Harness(["platform_controls"])
    controls = harness.container.resolve(PlatformControls)
    quiet = harness.client.get(STATUS)
    assert quiet.headers["cache-control"].startswith("public, max-age=0, s-maxage=15")
    assert {k: v for k, v in quiet.json().items() if k != "asOf"} == {
        "status": "ok", "maintenance": {"enabled": False, "includeRunning": False, "message": ""},
        "announcement": None, "disabledFeatures": []}
    controls.set_feature("code_runs", enabled=False, message="Queue is full.", actor=ACTOR)
    body = harness.client.get(STATUS)
    assert [f["feature"] for f in body.json()["disabledFeatures"]][:2] == ["code_runs", "code_runs_python"]
    assert all(f["message"] == "Queue is full." for f in body.json()["disabledFeatures"])
    assert ACTOR not in body.text   # who did it is for the console only


def test_an_announcement_shows_only_in_its_window() -> None:
    harness = Harness(["platform_controls"])
    controls, clock = harness.container.resolve(PlatformControls), harness.clock
    start, end = clock.now() + timedelta(hours=1), clock.now() + timedelta(hours=2)
    before, after = controls.set_announcement(text="Exam week", level="warning", starts_at=start, ends_at=end,
                                              actor=ACTOR)
    assert before is None and after["level"] == "warning"
    assert harness.client.get(STATUS).json()["announcement"] is None
    assert controls.overview()["announcement"]["state"] == "scheduled"
    clock.advance(3600)
    shown = harness.client.get(STATUS).json()["announcement"]
    assert shown["text"] == "Exam week" and shown["id"]
    clock.advance(3600)
    assert harness.client.get(STATUS).json()["announcement"] is None
    assert controls.overview()["announcement"]["state"] == "ended"
    assert controls.clear_announcement(actor=ACTOR)["text"] == "Exam week"
    assert controls.overview()["announcement"] is None


def test_changes_are_validated() -> None:
    controls = Harness(["platform_controls"]).container.resolve(PlatformControls)
    with pytest.raises(NotFound):
        controls.set_feature("nope", enabled=False, message="", actor=ACTOR)
    with pytest.raises(ValidationFailed):
        controls.set_feature("signup", enabled=False, message="x" * 301, actor=ACTOR)
    for bad in ({"text": " "}, {"level": "loud"}, {"ends_at": FrozenClock().now() - timedelta(days=1)}):
        with pytest.raises(ValidationFailed):
            controls.set_announcement(**{"text": "Hi", "level": "info", "starts_at": None, "ends_at": None,
                                         **bad}, actor=ACTOR)
