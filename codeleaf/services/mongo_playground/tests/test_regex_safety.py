"""RegexSafetyPolicy finds nested repetition through every kind of sub-pattern."""

import pytest

from codeleaf.services.mongo_playground.domain.policies import RegexSafetyPolicy


@pytest.mark.parametrize("pattern", [
    "(a+)+",               # group (SUBPATTERN)
    "x|(b+)*",             # alternation inside a group (BRANCH)
    "(?:a|(b+)+)",         # branch inside a non-capturing group
    "(?=(a+)+)b",          # look-ahead (ASSERT)
    "(?!(a*)*)b",          # negative look-ahead (ASSERT_NOT)
    "(a)?(?(1)(b+)+|c)",   # conditional group (GROUPREF_EXISTS), yes-branch
    "(a)?(?(1)c|(b+)+)",   # conditional group, no-branch
])
def test_nested_repeats_are_refused(pattern: str) -> None:
    assert "nests one repetition" in RegexSafetyPolicy.problem(pattern)


@pytest.mark.parametrize("pattern", [
    "a+b+", "(ab)+", "x|y+", "(?=a+)b", "(a)?(?(1)b+|c)", "(a{1})+", "^[a-z]+$",
])
def test_safe_patterns_pass(pattern: str) -> None:
    assert RegexSafetyPolicy.problem(pattern) is None
