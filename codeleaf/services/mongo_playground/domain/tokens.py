"""Tokenizer for the mongo-shell query language (a small subset of JavaScript).

There is no division operator in the grammar, so a ``/`` that does not start a
comment always starts a regular-expression literal.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Any

from codeleaf.services.mongo_playground.domain.errors import query_error


class TokenKind(str, Enum):
    PUNCT = "punctuation"
    STRING = "string"
    NUMBER = "number"
    IDENT = "identifier"
    REGEX = "regular expression"
    EOF = "end of query"


@dataclass(frozen=True)
class Token:
    kind: TokenKind
    value: Any
    position: int

    def is_punct(self, char: str) -> bool:
        return self.kind is TokenKind.PUNCT and self.value == char

    def is_ident(self, name: str | None = None) -> bool:
        return self.kind is TokenKind.IDENT and (name is None or self.value == name)

    def describe(self) -> str:
        if self.kind is TokenKind.EOF:
            return "the end of the query"
        if self.kind is TokenKind.STRING:
            return f"string {self.value!r}"
        if self.kind is TokenKind.REGEX:
            return "a regular expression"
        return f"'{self.value}'"


_PUNCTUATION = frozenset("{}[](),:.;-+")
_SIMPLE_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f", "v": "\v", "0": "\0"}
_QUOTES = frozenset("\"'`")
_JS_OPERATORS = frozenset("=<>!&|*%?^~")


def _ident_start(char: str) -> bool:
    return char.isalpha() or char in ("_", "$")


def _ident_part(char: str) -> bool:
    return char.isalnum() or char in ("_", "$")


class Lexer:
    def __init__(self, source: str) -> None:
        self._src = source
        self._pos = 0

    def tokenize(self) -> list[Token]:
        tokens: list[Token] = []
        while True:
            self._skip_trivia()
            if self._pos >= len(self._src):
                tokens.append(Token(TokenKind.EOF, None, self._pos))
                return tokens
            tokens.append(self._next_token())

    # Dispatch -----------------------------------------------------------
    def _next_token(self) -> Token:
        char = self._src[self._pos]
        if char in _QUOTES:
            return self._string(char)
        if char.isdigit() or (char == "." and self._peek(1).isdigit()):
            return self._number()
        if char == "/":
            return self._regex()
        if char in _PUNCTUATION:
            self._pos += 1
            return Token(TokenKind.PUNCT, char, self._pos - 1)
        if _ident_start(char):
            return self._identifier()
        if char in _JS_OPERATORS:
            raise self._error(f"Unexpected character {char!r}: JavaScript functions, variables and operators are "
                              "not supported, only query values", self._pos)
        raise self._error(f"Unexpected character {char!r}", self._pos)

    # Trivia -------------------------------------------------------------
    def _skip_trivia(self) -> None:
        src = self._src
        while self._pos < len(src):
            char = src[self._pos]
            if char.isspace():
                self._pos += 1
            elif src.startswith("//", self._pos):
                end = src.find("\n", self._pos)
                self._pos = len(src) if end < 0 else end + 1
            elif src.startswith("/*", self._pos):
                end = src.find("*/", self._pos + 2)
                if end < 0:
                    raise self._error("Unterminated /* comment", self._pos)
                self._pos = end + 2
            else:
                return

    # Literals -----------------------------------------------------------
    def _string(self, quote: str) -> Token:
        start = self._pos
        self._pos += 1
        out: list[str] = []
        src = self._src
        while True:
            if self._pos >= len(src):
                raise self._error("Unterminated string", start)
            char = src[self._pos]
            if char == quote:
                self._pos += 1
                return Token(TokenKind.STRING, "".join(out), start)
            if char == "\\":
                out.append(self._escape())
                continue
            if char == "\n" and quote != "`":
                raise self._error("Unterminated string (strings cannot span lines)", start)
            if quote == "`" and src.startswith("${", self._pos):
                raise self._error("Template literals with ${...} are not supported", self._pos)
            out.append(char)
            self._pos += 1

    def _escape(self) -> str:
        start = self._pos
        self._pos += 1  # the backslash
        if self._pos >= len(self._src):
            raise self._error("Unterminated escape sequence", start)
        char = self._src[self._pos]
        self._pos += 1
        if char in _SIMPLE_ESCAPES:
            return _SIMPLE_ESCAPES[char]
        if char == "x":
            return self._hex_digits(2, start)
        if char == "u":
            if self._peek(0) == "{":
                end = self._src.find("}", self._pos)
                if end < 0:
                    raise self._error("Invalid \\u{...} escape", start)
                digits = self._src[self._pos + 1:end]
                self._pos = end + 1
                return self._code_point(digits, start)
            return self._hex_digits(4, start)
        if char == "\r" and self._peek(0) == "\n":
            self._pos += 1
            return ""
        if char in "\n\r":
            return ""  # line continuation
        return char

    def _hex_digits(self, count: int, start: int) -> str:
        digits = self._src[self._pos:self._pos + count]
        self._pos += count
        if len(digits) != count:
            raise self._error("Invalid escape sequence", start)
        return self._code_point(digits, start)

    def _code_point(self, digits: str, start: int) -> str:
        try:
            return chr(int(digits, 16))
        except (ValueError, OverflowError) as exc:
            raise self._error("Invalid escape sequence", start) from exc

    def _number(self) -> Token:
        start = self._pos
        src = self._src
        if src.startswith(("0x", "0X"), start):
            self._pos += 2
            while self._pos < len(src) and src[self._pos] in "0123456789abcdefABCDEF":
                self._pos += 1
            text = src[start + 2:self._pos]
            if not text:
                raise self._error("Invalid hexadecimal number", start)
            self._reject_trailing_identifier(start)
            return Token(TokenKind.NUMBER, int(text, 16), start)
        self._consume_digits()
        is_float = False
        # "1.5", ".5" and "5." are numbers; "5.x" never occurs in the grammar.
        if self._peek(0) == "." and not _ident_start(self._peek(1)):
            is_float = True
            self._pos += 1
            self._consume_digits()
        if self._peek(0) in ("e", "E"):
            mark = self._pos
            self._pos += 1
            if self._peek(0) in ("+", "-"):
                self._pos += 1
            if not self._peek(0).isdigit():
                raise self._error("Invalid number exponent", mark)
            self._consume_digits()
            is_float = True
        self._reject_trailing_identifier(start)
        text = src[start:self._pos]
        return Token(TokenKind.NUMBER, float(text) if is_float else int(text), start)

    def _consume_digits(self) -> None:
        while self._peek(0).isdigit():
            self._pos += 1

    def _reject_trailing_identifier(self, start: int) -> None:
        if _ident_start(self._peek(0)):
            raise self._error("Invalid number", start)

    def _regex(self) -> Token:
        start = self._pos
        self._pos += 1
        src = self._src
        in_class = False
        pattern: list[str] = []
        while True:
            if self._pos >= len(src) or src[self._pos] == "\n":
                raise self._error("Unterminated regular expression", start)
            char = src[self._pos]
            if char == "\\":
                pattern.append(src[self._pos:self._pos + 2])
                self._pos += 2
                continue
            if char == "[":
                in_class = True
            elif char == "]":
                in_class = False
            elif char == "/" and not in_class:
                self._pos += 1
                break
            pattern.append(char)
            self._pos += 1
        if not pattern:
            raise self._error("Empty regular expression", start)
        flags_start = self._pos
        while _ident_part(self._peek(0)):
            self._pos += 1
        return Token(TokenKind.REGEX, ("".join(pattern), src[flags_start:self._pos]), start)

    def _identifier(self) -> Token:
        start = self._pos
        while _ident_part(self._peek(0)):
            self._pos += 1
        return Token(TokenKind.IDENT, self._src[start:self._pos], start)

    # Helpers ------------------------------------------------------------
    def _peek(self, ahead: int) -> str:
        index = self._pos + ahead
        return self._src[index] if index < len(self._src) else ""

    def _error(self, message: str, offset: int):
        return query_error(message, self._src, offset)
