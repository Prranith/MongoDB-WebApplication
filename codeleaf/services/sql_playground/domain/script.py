"""Splits a script into statements at top-level semicolons."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterator

from codeleaf.services.sql_playground.domain.tokens import SqlToken, SqlTokenizer, SqlTokenKind


@dataclass(frozen=True)
class Statement:
    number: int                    # 1-based position in the script
    tokens: tuple[SqlToken, ...]   # every token, comments included

    @property
    def significant(self) -> tuple[SqlToken, ...]:
        return tuple(t for t in self.tokens if t.is_significant)

    @property
    def text(self) -> str:
        return "".join(t.text for t in self.tokens).strip()

    @property
    def first_word(self) -> str:
        significant = self.significant
        return significant[0].word if significant else ""

    def top_level(self) -> Iterator[tuple[int, SqlToken]]:
        """(index into ``significant``, token) for tokens outside any parentheses."""
        depth = 0
        for index, token in enumerate(self.significant):
            if token.kind is SqlTokenKind.PUNCT and token.text == "(":
                depth += 1
            elif token.kind is SqlTokenKind.PUNCT and token.text == ")":
                depth = max(0, depth - 1)
            elif depth == 0:
                yield index, token


class ScriptSplitter:
    def __init__(self, tokenizer: SqlTokenizer | None = None) -> None:
        self._tokenizer = tokenizer or SqlTokenizer()

    def split(self, script: str) -> list[Statement]:
        statements: list[Statement] = []
        current: list[SqlToken] = []
        for token in self._tokenizer.tokenize(script):
            if token.kind is SqlTokenKind.PUNCT and token.text == ";":
                self._flush(current, statements)
                current = []
            else:
                current.append(token)
        self._flush(current, statements)
        return statements

    @staticmethod
    def _flush(tokens: list[SqlToken], statements: list[Statement]) -> None:
        if any(t.is_significant for t in tokens):  # comment-only fragments are not statements
            statements.append(Statement(number=len(statements) + 1, tokens=tuple(tokens)))
