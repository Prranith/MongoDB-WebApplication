"""A quote- and comment-aware SQL tokenizer.

Validation and dialect rewriting work on tokens, so keywords are recognised
only where they are keywords: never inside 'string literals', "quoted",
`backticked` or [bracketed] identifiers, or comments.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from enum import Enum
from typing import Protocol

from codeleaf.contracts.query_engines import QueryFailed


class SqlTokenKind(str, Enum):
    WORD = "word"                  # keyword or unquoted identifier
    QUOTED_IDENT = "quoted identifier"
    STRING = "string"
    NUMBER = "number"
    PUNCT = "punctuation"
    COMMENT = "comment"
    SPACE = "whitespace"


@dataclass(frozen=True)
class SqlToken:
    kind: SqlTokenKind
    text: str
    start: int

    @property
    def end(self) -> int:
        return self.start + len(self.text)

    @property
    def is_significant(self) -> bool:
        return self.kind not in (SqlTokenKind.COMMENT, SqlTokenKind.SPACE)

    @property
    def word(self) -> str:
        """Lower-cased text for WORD tokens, '' for everything else."""
        return self.text.lower() if self.kind is SqlTokenKind.WORD else ""

    @property
    def identifier(self) -> str:
        """The identifier this token names (unquoted), or ''."""
        if self.kind is SqlTokenKind.WORD:
            return self.text
        if self.kind is SqlTokenKind.QUOTED_IDENT:
            body = self.text[1:-1]
            closing = self.text[-1]
            return body.replace(closing * 2, closing) if closing != "]" else body
        return ""


_CLOSERS = {"'": "'", '"': '"', "`": "`", "[": "]"}


class TokenScanner(Protocol):
    """One kind of token. ``scan`` returns where the token starting at
    ``index`` ends, or None when this scanner does not recognise it."""

    kind: SqlTokenKind

    def scan(self, source: str, index: int) -> int | None: ...


class _WhitespaceScanner:
    kind = SqlTokenKind.SPACE

    def scan(self, source: str, index: int) -> int | None:
        if not source[index].isspace():
            return None
        end = index + 1
        while end < len(source) and source[end].isspace():
            end += 1
        return end


class _LineCommentScanner:
    kind = SqlTokenKind.COMMENT

    def scan(self, source: str, index: int) -> int | None:
        if not (source.startswith("--", index) or source[index] == "#"):
            return None
        newline = source.find("\n", index)
        return len(source) if newline < 0 else newline


class _BlockCommentScanner:
    kind = SqlTokenKind.COMMENT

    def scan(self, source: str, index: int) -> int | None:
        if not source.startswith("/*", index):
            return None
        close = source.find("*/", index + 2)
        if close < 0:
            raise QueryFailed("Unterminated SQL comment")
        return close + 2


class _QuotedScanner:
    """'string', "identifier", `identifier` or [identifier]; doubled closers escape."""

    def __init__(self, opener: str, kind: SqlTokenKind) -> None:
        self._opener = opener
        self._closer = _CLOSERS[opener]
        self.kind = kind

    def scan(self, source: str, index: int) -> int | None:
        if source[index] != self._opener:
            return None
        closer, position = self._closer, index + 1
        while position < len(source):
            if source[position] == closer:
                if closer != "]" and source.startswith(closer * 2, position):
                    position += 2
                    continue
                return position + 1
            position += 1
        raise QueryFailed("Unterminated SQL string" if closer == "'" else "Unterminated quoted identifier")


class _NumberScanner:
    kind = SqlTokenKind.NUMBER

    def scan(self, source: str, index: int) -> int | None:
        char, length = source[index], len(source)
        if not (char.isdigit() or (char == "." and index + 1 < length and source[index + 1].isdigit())):
            return None
        end = index + 1
        while end < length and (source[end].isalnum() or source[end] == "." or
                                (source[end] in "+-" and source[end - 1] in "eE")):
            end += 1
        return end


class _WordScanner:
    kind = SqlTokenKind.WORD

    def scan(self, source: str, index: int) -> int | None:
        if not (source[index].isalpha() or source[index] in "_$@"):
            return None
        end = index + 1
        while end < len(source) and (source[end].isalnum() or source[end] in "_$"):
            end += 1
        return end


class _PunctuationScanner:
    """The fallback: any other single character."""

    kind = SqlTokenKind.PUNCT

    def scan(self, source: str, index: int) -> int | None:
        return index + 1


DEFAULT_SCANNERS: tuple[TokenScanner, ...] = (
    _WhitespaceScanner(),
    _LineCommentScanner(),
    _BlockCommentScanner(),
    _QuotedScanner("'", SqlTokenKind.STRING),
    _QuotedScanner('"', SqlTokenKind.QUOTED_IDENT),
    _QuotedScanner("`", SqlTokenKind.QUOTED_IDENT),
    _QuotedScanner("[", SqlTokenKind.QUOTED_IDENT),
    _NumberScanner(),
    _WordScanner(),
    _PunctuationScanner(),
)


class SqlTokenizer:
    """Splits SQL into tokens with a chain of scanners: the first scanner that
    recognises the text at the current position produces the token. A new
    token kind is a new scanner, not a change to this loop."""

    def __init__(self, scanners: Sequence[TokenScanner] = DEFAULT_SCANNERS) -> None:
        self._scanners = tuple(scanners)

    def tokenize(self, source: str) -> list[SqlToken]:
        tokens: list[SqlToken] = []
        index = 0
        while index < len(source):
            kind, end = self._next(source, index)
            tokens.append(SqlToken(kind, source[index:end], index))
            index = end
        return tokens

    def _next(self, source: str, index: int) -> tuple[SqlTokenKind, int]:
        for scanner in self._scanners:
            end = scanner.scan(source, index)
            if end is not None and end > index:
                return scanner.kind, end
        return SqlTokenKind.PUNCT, index + 1
