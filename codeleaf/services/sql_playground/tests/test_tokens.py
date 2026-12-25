"""The tokenizer: a chain of scanners, extensible without editing the loop."""

from __future__ import annotations

import pytest

from codeleaf.contracts.query_engines import QueryFailed
from codeleaf.services.sql_playground.domain.tokens import DEFAULT_SCANNERS, SqlTokenizer, SqlTokenKind


def kinds(sql: str, tokenizer: SqlTokenizer | None = None) -> list[tuple[str, str]]:
    return [(t.kind.name, t.text) for t in (tokenizer or SqlTokenizer()).tokenize(sql) if t.is_significant]


def test_keywords_inside_strings_comments_and_quotes_stay_inert() -> None:
    sql = "SELECT 'DROP x', \"DROP\", [DROP], `DROP` -- DROP\n/* DROP */ FROM t WHERE n > 1.5e+3"
    assert kinds(sql) == [
        ("WORD", "SELECT"), ("STRING", "'DROP x'"), ("PUNCT", ","), ("QUOTED_IDENT", '"DROP"'), ("PUNCT", ","),
        ("QUOTED_IDENT", "[DROP]"), ("PUNCT", ","), ("QUOTED_IDENT", "`DROP`"), ("WORD", "FROM"), ("WORD", "t"),
        ("WORD", "WHERE"), ("WORD", "n"), ("PUNCT", ">"), ("NUMBER", "1.5e+3"),
    ]


def test_tokens_cover_the_source_exactly() -> None:
    sql = "select  'it''s' # note\nfrom x"
    assert "".join(t.text for t in SqlTokenizer().tokenize(sql)) == sql


@pytest.mark.parametrize("sql, message", [("SELECT 'open", "Unterminated SQL string"),
                                          ('SELECT "open', "Unterminated quoted identifier"),
                                          ("SELECT /* open", "Unterminated SQL comment")])
def test_unterminated_tokens_fail_clearly(sql: str, message: str) -> None:
    with pytest.raises(QueryFailed, match=message):
        SqlTokenizer().tokenize(sql)


def test_a_new_token_kind_is_a_new_scanner() -> None:
    class Placeholder:
        kind = SqlTokenKind.WORD

        def scan(self, source: str, index: int) -> int | None:
            if source[index] != "?":
                return None
            return index + 1

    tokenizer = SqlTokenizer((Placeholder(), *DEFAULT_SCANNERS))
    assert kinds("a = ?", tokenizer) == [("WORD", "a"), ("PUNCT", "="), ("WORD", "?")]
