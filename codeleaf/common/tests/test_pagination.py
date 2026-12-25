"""Cursor helpers shared by every paged list."""

from __future__ import annotations

from codeleaf.common.pagination import decode_cursor, trim_overfetch


def test_extra_row_yields_a_cursor_from_the_last_kept_row() -> None:
    items, cursor = trim_overfetch(["a", "b", "c"], 2, lambda row: {"after": row})
    assert items == ["a", "b"] and decode_cursor(cursor) == {"after": "b"}


def test_last_page_has_no_cursor() -> None:
    assert trim_overfetch(["a", "b"], 2, lambda row: {"after": row}) == (["a", "b"], None)
    assert trim_overfetch([], 2, lambda row: {"after": row}) == ([], None)
