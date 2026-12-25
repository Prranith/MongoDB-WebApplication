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
