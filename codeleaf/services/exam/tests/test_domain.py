"""Pure domain rules: settings, schedule, lifecycle, admission, ranking."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from codeleaf.common.errors import ValidationFailed
from codeleaf.services.exam.domain.errors import (
    AlreadySubmitted,
    ExamAlreadyStartedError,
    ExamEndedError,
    ExamLocked,
    ExamNotLiveError,
    IdentityMismatch,
    ParticipantRemoved,
)
from codeleaf.services.exam.domain.lifecycle import ExamStatus, Lifecycle, LifecycleEvent, Operation
from codeleaf.services.exam.domain.participant import (
    AdmissionKind,
    AdmissionPolicy,
    JoinForm,
    Participant,
    Removal,
    Standing,
)
from codeleaf.services.exam.domain.ranking import RankingPolicy
from codeleaf.services.exam.domain.schedule import SchedulePolicy
from codeleaf.services.exam.domain.settings import ExamSettings

NOW = datetime(2026, 6, 1, 9, 0, tzinfo=UTC)


def test_settings_are_clamped_with_defaults() -> None:
    settings = ExamSettings.create({"duration_minutes": 999, "max_fullscreen_exits": 0, "max_copy_paste_attempts": "7"})
    assert (settings.duration_minutes, settings.max_fullscreen_exits, settings.max_copy_paste_attempts) == (300, 1, 7)
    assert ExamSettings.create().duration_minutes == 60
    with pytest.raises(ValidationFailed):
        ExamSettings.create({"duration_minutes": "soon"})


def test_live_exams_only_change_server_read_settings_and_ended_change_nothing() -> None:
    settings = ExamSettings.create({"timed": True})
    assert settings.apply({"max_fullscreen_exits": 9}, ExamStatus.LIVE).max_fullscreen_exits == 9
    with pytest.raises(ValidationFailed):
        settings.apply({"duration_minutes": 30}, ExamStatus.LIVE)
    with pytest.raises(ExamEndedError):
        settings.apply({"max_fullscreen_exits": 9}, ExamStatus.ENDED)


def test_schedule_accepts_seconds_milliseconds_and_iso_within_bounds() -> None:
    later = NOW + timedelta(hours=1)
    assert SchedulePolicy.parse_start(int(later.timestamp()), NOW) == later
    assert SchedulePolicy.parse_start(int(later.timestamp()) * 1000, NOW) == later
    assert SchedulePolicy.parse_start(later.isoformat(), NOW) == later
    assert SchedulePolicy.parse_start(None, NOW) is None
    with pytest.raises(ValidationFailed):
        SchedulePolicy.parse_start(int((NOW + timedelta(seconds=30)).timestamp()), NOW)
    with pytest.raises(ValidationFailed):
        SchedulePolicy.parse_start(int((NOW + timedelta(days=91)).timestamp()), NOW)


def test_lifecycle_transition_table_and_operation_errors() -> None:
    assert Lifecycle.next(ExamStatus.WAITING, LifecycleEvent.START) is ExamStatus.LIVE
    assert Lifecycle.next(ExamStatus.ENDED, LifecycleEvent.START) is None
    assert Lifecycle.next(ExamStatus.WAITING, LifecycleEvent.TIMER_END) is None
    assert set(Lifecycle.sources(LifecycleEvent.END)) == {ExamStatus.WAITING, ExamStatus.LIVE}
    with pytest.raises(ExamNotLiveError):
        Lifecycle.require(ExamStatus.WAITING, Operation.SUBMIT)
    with pytest.raises(ExamAlreadyStartedError):
        Lifecycle.require(ExamStatus.LIVE, Operation.DISCARD)
    with pytest.raises(ExamEndedError):
        Lifecycle.require(ExamStatus.ENDED, Operation.EDIT_PAPER)


def test_join_form_normalises_and_validates() -> None:
    form = JoinForm.parse("  ada   lovelace ", "21a-05", "cse", None)
    assert (form.name, form.roll_no, form.branch, form.section) == ("ada lovelace", "21A-05", "CSE", "A")
    for bad in [("Al", "21A05", "CSE"), ("Ada 1", "21A05", "CSE"), ("Ada", "21 A", "CSE"), ("Ada", "21A05", "")]:
        with pytest.raises(ValidationFailed):
            JoinForm.parse(*bad)


def _person(sid="aaaaaaaaaaaa", account="u1", roll="21A1", name="Ada Lovelace", score=0.0, last=None, **kw):
    return Participant("R", sid, account, name, roll, "CSE", "A", NOW, standing=Standing(score, 0, 0, last), **kw)


def test_admission_rules() -> None:
    form = JoinForm.parse("Ada Lovelace", "21A1", "CSE")
    assert AdmissionPolicy.decide(form, "u1", [], locked=False).kind is AdmissionKind.NEW_SEAT
    assert AdmissionPolicy.decide(form, "u1", [_person()], locked=True).kind is AdmissionKind.REJOIN
    with pytest.raises(ExamLocked):
        AdmissionPolicy.decide(form, "u1", [], locked=True)
    with pytest.raises(IdentityMismatch):                         # same roll, other name: impersonation
        AdmissionPolicy.decide(form, "u2", [_person(name="Grace Hopper")], locked=False)
    with pytest.raises(IdentityMismatch):                         # an account cannot switch roll numbers
        AdmissionPolicy.decide(form, "u1", [_person(roll="21A9")], locked=False)
    with pytest.raises(ParticipantRemoved):
        AdmissionPolicy.decide(form, "u1", [_person(removed=Removal("bye", NOW))], locked=False)
    with pytest.raises(AlreadySubmitted):
        AdmissionPolicy.decide(form, "u1", [_person(finished=True)], locked=False)


def test_competition_ranking_keeps_fractions_and_breaks_ties_by_time() -> None:
    early, late = NOW, NOW + timedelta(minutes=5)
    people = [_person("000000000001", score=7.5, last=late), _person("000000000002", score=7.5, last=early),
              _person("000000000003", score=9.25, last=late), _person("000000000004", score=1)]
    ranked = RankingPolicy.rank(people)
    assert [(r.rank, r.participant.student_id, r.score) for r in ranked] == [
        (1, "000000000003", 9.25), (2, "000000000002", 7.5), (2, "000000000001", 7.5), (4, "000000000004", 1.0)]


def test_removed_without_keeping_score_counts_as_zero() -> None:
    removed = _person("000000000001", score=10, removed=Removal("x", NOW, keep_score=False))
    kept = _person("000000000002", score=5, removed=Removal("x", NOW, keep_score=True))
    assert [r.participant.student_id for r in RankingPolicy.rank([removed, kept])] == ["000000000002", "000000000001"]


def test_natural_roll_order() -> None:
    rolls = ["21A10", "21A2", "", "20B1"]
    people = [_person(f"00000000000{i}", roll=r) for i, r in enumerate(rolls)]
    assert [p.roll_no for p in sorted(people, key=RankingPolicy.roll_key)] == ["20B1", "21A2", "21A10", ""]


def test_strict_proctoring_turns_on_fullscreen_and_the_paste_block() -> None:
    settings = ExamSettings.create({"strict_proctoring": True, "fullscreen_required": False})
    assert settings.strict_proctoring and settings.fullscreen_required and settings.block_copy_paste
    assert ExamSettings.create().strict_proctoring is False
