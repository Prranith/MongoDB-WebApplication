from __future__ import annotations

import pytest

from codeleaf.common import progress
from codeleaf.common.progress import ProgressEvent, ProgressReporter


def _reporter() -> tuple[ProgressReporter, list[ProgressEvent]]:
    events: list[ProgressEvent] = []
    return ProgressReporter(sink=events.append), events


def test_nested_spans_map_onto_the_parent_range() -> None:
    reporter, events = _reporter()

    with reporter.span(0.5, 1.0):
        reporter.report(0.5, "half of the second half")
        with reporter.span(0.0, 0.5):
            reporter.report(1.0, "end of the inner span")

    assert [e.percent for e in events] == [75, 75]


def test_range_is_restored_after_the_block_even_when_it_raises() -> None:
    reporter, events = _reporter()

    with pytest.raises(RuntimeError):
        with reporter.span(0.0, 0.1):
            raise RuntimeError("boom")
    reporter.report(0.5, "back on the full scale")

    assert events[-1].percent == 50


def test_percent_never_goes_backwards() -> None:
    reporter, events = _reporter()

    reporter.report(0.8, "far")
    with reporter.span(0.0, 0.5):
        reporter.report(0.2, "earlier stage")

    assert [e.percent for e in events] == [80, 80]


def test_module_span_delegates_to_the_active_reporter_or_does_nothing() -> None:
    with progress.span(0.0, 0.5):
        progress.report(1.0, "nobody listening")  # no reporter: a no-op

    reporter, events = _reporter()
    token = progress.activate(reporter)
    try:
        with progress.span(0.0, 0.5):
            progress.report(1.0, "done")
    finally:
        progress.deactivate(token)

    assert [e.percent for e in events] == [50]


def test_scope_names_the_part_and_details_can_be_kept_from_the_reader() -> None:
    reporter, events = _reporter()

    with reporter.span(0.0, 0.5, "Your code"):
        with reporter.span(0.0, 1.0):
            reporter.report(1.0, "Running", "./main")
        with reporter.span(0.0, 1.0, details=False):
            reporter.report(1.0, "Preparing the result", "132 rows")
    reporter.report(1.0, "Finished", "3 ms")

    assert [(e.scope, e.label, e.detail) for e in events] == [
        ("Your code", "Running", "./main"), ("Your code", "Preparing the result", ""), ("", "Finished", "3 ms")]
    assert events[0].to_dict()["scope"] == "Your code" and "scope" not in events[-1].to_dict()


def test_active_only_while_someone_listens() -> None:
    assert not progress.active()
    token = progress.activate(_reporter()[0])
    assert progress.active()
    progress.deactivate(token)
    assert not progress.active()
