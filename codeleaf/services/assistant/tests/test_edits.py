"""Reading edit blocks out of a streamed reply, and placing them in the file."""

from __future__ import annotations

import pytest

from codeleaf.services.assistant.domain.edits import (
    AMBIGUOUS,
    INCOMPLETE,
    MALFORMED,
    NOT_FOUND,
    OVERLAPS,
    SHORTENED,
    EditBlock,
    apply_edits,
)
from codeleaf.services.assistant.domain.reply import EditStarted, Prose, ReplyScanner
from codeleaf.services.assistant.domain.turn import Selection

FILE = "def add(a, b):\n    return a - b\n\n\ndef mul(a, b):\n    return a * b\n"
REPLY = """The operator is wrong.

<<<<<<< SEARCH
    return a - b
=======
    return a + b
>>>>>>> REPLACE

Nothing else changes.
"""


def scan(reply: str, *, size: int = 7, edits: bool = True) -> tuple[ReplyScanner, list]:
    scanner = ReplyScanner(edits=edits)
    events = []
    for at in range(0, len(reply), size):
        events += scanner.feed(reply[at:at + size])
    events += scanner.finish()
    return scanner, events


# Scanner -------------------------------------------------------------------------------
@pytest.mark.parametrize("size", [1, 2, 5, 13, 1000])
def test_blocks_are_read_and_never_shown_whatever_the_piece_size(size: int) -> None:
    scanner, events = scan(REPLY, size=size)
    assert scanner.blocks == [EditBlock("    return a - b", "    return a + b")]
    assert scanner.prose == "The operator is wrong.\n\n\nNothing else changes."
    assert "".join(e.text for e in events if isinstance(e, Prose)).strip() == scanner.prose
    assert [e.number for e in events if isinstance(e, EditStarted)] == [1]


@pytest.mark.parametrize("size", [1, 9, 1000])
def test_a_fence_around_blocks_is_dropped_but_a_real_code_block_stays(size: int) -> None:
    reply = ("Use this:\n```python\nprint(1)\n```\nThen:\n```python\n<<<<<<< SEARCH\na\n=======\nb\n"
             ">>>>>>> REPLACE\n```\nDone.")
    scanner, _ = scan(reply, size=size)
    assert scanner.blocks == [EditBlock("a", "b")]
    assert scanner.prose == "Use this:\n```python\nprint(1)\n```\nThen:\nDone."


def test_prose_is_passed_on_before_its_line_is_complete() -> None:
    scanner = ReplyScanner(edits=True)
    assert list(scanner.feed("Fix the")) == [Prose("Fix the")]
    assert list(scanner.feed(" loop\n<<")) == [Prose(" loop\n")]          # "<<" may be a marker: held back
    assert list(scanner.feed(" is a shift\n")) == [Prose("<< is a shift\n")]


def test_ask_mode_shows_everything_as_it_is() -> None:
    scanner, _ = scan(REPLY, edits=False)
    assert scanner.blocks == [] and scanner.prose == REPLY.strip()


@pytest.mark.parametrize(("reply", "problem"), [
    ("<<<<<<< SEARCH\na\n=======\nb\nc", INCOMPLETE),
    ("<<<<<<< SEARCH\na", INCOMPLETE),
    ("<<<<<<< FILE\nint main() {\n", INCOMPLETE),
    ("<<<<<<< SEARCH\na\n>>>>>>> REPLACE\n", MALFORMED),
    ("<<<<<<< SEARCH\nx\n=======\ny\n=======\nz\n>>>>>>> REPLACE\n", MALFORMED),     # "=======" inside the code
])
def test_unfinished_or_ambiguous_blocks_are_never_changes(reply: str, problem: str) -> None:
    scanner, _ = scan(reply)
    outcome = apply_edits("a\nx\n", scanner.blocks)
    assert outcome.code == "a\nx\n" and outcome.applied == 0 and outcome.rejected == (problem,)


def test_whole_file_block_with_an_inner_fence() -> None:
    scanner, _ = scan("<<<<<<< FILE\n```cpp\nint x;\n```\n>>>>>>> FILE")
    assert scanner.blocks == [EditBlock(None, "int x;")]


# Placing -------------------------------------------------------------------------------
def test_several_edits_are_placed_in_the_original_file() -> None:
    outcome = apply_edits(FILE, [EditBlock("    return a * b", "    # product\n    return a * b"),
                                 EditBlock("    return a - b", "    return a + b")])
    assert outcome.code == ("def add(a, b):\n    return a + b\n\n\ndef mul(a, b):\n    # product\n    return a * b\n")
    assert outcome.applied == 2 and outcome.rejected == ()


def test_deleting_lines_removes_them_whole() -> None:
    assert apply_edits("a\nb\nc", [EditBlock("b", "")]).code == "a\nc"


def test_trailing_space_and_one_uniform_indent_difference_are_forgiven() -> None:
    assert apply_edits("x = 1  \n", [EditBlock("x = 1", "x = 2")]).code == "x = 2\n"
    code = "class A:\n    def f(self):\n        return 1\n"
    outcome = apply_edits(code, [EditBlock("def f(self):\n    return 1",
                                           "def f(self):\n    if self:\n        return 2")])
    assert outcome.code == "class A:\n    def f(self):\n        if self:\n            return 2\n"


@pytest.mark.parametrize(("blocks", "reason"), [
    ([EditBlock("return a / b", "x")], NOT_FOUND),
    ([EditBlock("", "x")], NOT_FOUND),
    ([EditBlock("dup", "x")], AMBIGUOUS),
    ([EditBlock("one\ntwo", "1\n2"), EditBlock("two", "2")], OVERLAPS),
    ([EditBlock("one", "1\n// ... rest of the code")], SHORTENED),
    ([EditBlock(None, "one\n# ... existing code ...\n")], SHORTENED),
])
def test_edits_that_do_not_fit_are_refused(blocks: list[EditBlock], reason: str) -> None:
    assert apply_edits("one\ntwo\ndup\ndup\n", blocks).rejected == (reason,)


@pytest.mark.parametrize("line", [
    "...rest,", "  ...existing,", "...other", "...previous }", "...(existing as Options),", "...original.slice(1),",
    "...rest", "// same as above",
])
def test_code_that_only_looks_shortened_is_accepted(line: str) -> None:
    assert apply_edits("one\n", [EditBlock("one", f"{{\n{line}\n}}")]).code == f"{{\n{line}\n}}\n"


@pytest.mark.parametrize("line", [
    "// ...rest", "# ... (existing code)", "/* ... unchanged ... */", "... rest of the code ...", "...existing code...",
    "... unchanged", "...the rest of the function", "\u2026 other methods", "-- \u2026remaining columns", "...rest...",
])
def test_shortened_code_is_refused(line: str) -> None:
    assert apply_edits("one\n", [EditBlock("one", f"two\n{line}")]).rejected == (SHORTENED,)


def test_a_whole_file_written_from_an_excerpt_is_refused() -> None:
    blocks = [EditBlock(None, "x"), EditBlock("one", "1")]
    outcome = apply_edits("one\ntwo\n", blocks, Selection(1, 1), excerpt=True)
    assert outcome.code == "1\ntwo\n" and outcome.rejected == (SHORTENED,)


def test_a_selection_decides_between_repeated_lines() -> None:
    code = "i = 0\ni = 0\ni = 0"
    assert apply_edits(code, [EditBlock("i = 0", "i = 9")], Selection(2, 2)).code == "i = 0\ni = 9\ni = 0"
    assert apply_edits(code, [EditBlock("i = 0", "i = 9")], Selection(1, 2)).rejected == (AMBIGUOUS,)


def test_whole_file_keeps_the_end_of_the_file_as_it_was() -> None:
    assert apply_edits("a\nb\n", [EditBlock(None, "c\nd")]).code == "c\nd\n"
    assert apply_edits("a\nb", [EditBlock(None, "c\nd\n")]).code == "c\nd"
    assert apply_edits("", [EditBlock(None, "c\nd")]).code == "c\nd"


def test_an_edit_that_changes_nothing_is_not_a_change() -> None:
    outcome = apply_edits("a\n", [EditBlock("a", "a"), EditBlock(None, "a\n")])
    assert outcome.applied == 0 and outcome.rejected == ()
