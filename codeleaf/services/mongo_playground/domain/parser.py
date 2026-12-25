"""Recursive-descent parser: mongo-shell text -> :class:`ParsedQuery`.

Grammar (whitespace and ``//`` / ``/* */`` comments allowed anywhere)::

    query      := target ( "." call )+ ";"? EOF
    target     := "db" "." name ( "." name )*        -- db.orders, db.sales.archive
                | "db" "[" STRING "]"                 -- db["order-items"]
                | "db" "." "getCollection" "(" STRING ")"
                | name ( "." name )*                  -- the db. prefix is optional
    call       := IDENT "(" arguments ")"
    arguments  := ( value ( "," value )* ","? )?
    value      := object | array | STRING | number | REGEX
                | "true" | "false" | "null" | "undefined" | "Infinity" | "NaN"
                | "new"? CONSTRUCTOR "(" arguments ")"   -- Date, ISODate, ObjectId, NumberInt...
    number     := ( "-" | "+" )? ( NUMBER | "Infinity" )
    object     := "{" ( key ":" value ( "," key ":" value )* ","? )? "}"
    key        := IDENT | STRING | NUMBER                 -- includes $-operators
    array      := "[" arguments "]"

The parser only builds data. It knows nothing about which methods exist; the
interpreter's operation registry decides that.
"""

from __future__ import annotations

import math
import re
from datetime import datetime
from typing import Any, Callable

from bson.regex import Regex

from codeleaf.services.mongo_playground.domain.ast import MethodCall, ParsedQuery, is_valid_collection_name
from codeleaf.services.mongo_playground.domain.constructors import ConstructorRegistry
from codeleaf.services.mongo_playground.domain.errors import query_error
from codeleaf.services.mongo_playground.domain.tokens import Lexer, Token, TokenKind

_KEYWORD_VALUES: dict[str, Any] = {"true": True, "false": False, "null": None, "undefined": None,
                                   "Infinity": math.inf, "NaN": math.nan}
_REGEX_FLAGS = frozenset("imsxu")


class QueryParser:
    """Stateless and thread-safe; each :meth:`parse` call uses its own cursor."""

    MAX_DEPTH = 64

    def __init__(self, constructors: ConstructorRegistry, now: Callable[[], datetime]) -> None:
        self._constructors = constructors
        self._now = now

    def parse(self, source: str) -> ParsedQuery:
        return _ParseRun(source, Lexer(source).tokenize(), self).query()


class _ParseRun:
    def __init__(self, source: str, tokens: list[Token], parser: QueryParser) -> None:
        self._src = source
        self._tokens = tokens
        self._index = 0
        self._constructors = parser._constructors
        self._now = parser._now
        self._max_depth = parser.MAX_DEPTH

    # query / target -----------------------------------------------------
    def query(self) -> ParsedQuery:
        if self._peek().kind is TokenKind.EOF:
            raise self._error("The query is empty", self._peek())
        collection = self._target()
        if not self._peek().is_punct("."):
            raise self._error("Call a method on the collection, for example db.orders.find()", self._peek())
        calls: list[MethodCall] = []
        while self._accept_punct("."):
            calls.append(self._call())
        ended_statement = self._accept_punct(";")
        leftover = self._peek()
        if leftover.kind is not TokenKind.EOF:
            message = "Only one query can run at a time" if ended_statement else f"Unexpected {leftover.describe()}"
            raise self._error(message, leftover)
        return ParsedQuery(source=self._src, collection=collection, method=calls[0], modifiers=tuple(calls[1:]))

    def _target(self) -> str:
        first = self._next()
        if not first.is_ident():
            raise self._error("A query starts with db.<collection>, for example db.orders.find()", first)
        if first.value != "db":
            return self._collection(self._dotted_tail(first.value), first)
        if self._accept_punct("["):
            name = self._expect(TokenKind.STRING, "Expected a quoted collection name inside db[...]")
            self._expect_punct("]")
            return self._collection(name.value, name)
        self._expect_punct(".", "Expected '.' after db")
        name = self._expect(TokenKind.IDENT, "Expected a collection name after db.")
        if name.value == "getCollection" and self._peek().is_punct("("):
            self._next()
            quoted = self._expect(TokenKind.STRING, "getCollection() needs a quoted collection name")
            self._expect_punct(")")
            return self._collection(quoted.value, quoted)
        if self._peek().is_punct("("):
            raise self._error(f"db.{name.value}() is not supported; call a collection method such as "
                              "db.orders.find()", name)
        return self._collection(self._dotted_tail(name.value), name)

    def _dotted_tail(self, name: str) -> str:
        # db.sales.archive.find(): "sales.archive" is the collection because
        # "archive" is not followed by "(".
        while self._peek().is_punct(".") and self._peek(1).is_ident() and not self._peek(2).is_punct("("):
            self._next()
            name += "." + self._next().value
        return name

    def _collection(self, name: str, token: Token) -> str:
        if not is_valid_collection_name(name):
            raise self._error(f"Invalid collection name {name!r}", token)
        return name

    # calls ----------------------------------------------------------------
    def _call(self) -> MethodCall:
        name = self._expect(TokenKind.IDENT, "Expected a method name after '.'")
        self._expect_punct("(", f"Expected '(' after {name.value}")
        return MethodCall(name=name.value, args=tuple(self._sequence(")", depth=1)), position=name.position)

    def _sequence(self, close: str, depth: int) -> list[Any]:
        items: list[Any] = []
        while True:
            if self._accept_punct(close):
                return items
            items.append(self._value(depth))
            if self._accept_punct(","):
                continue
            self._expect_punct(close, f"Expected ',' or '{close}'")
            return items

    # values -----------------------------------------------------------------
    def _value(self, depth: int) -> Any:
        if depth > self._max_depth:
            raise self._error("The query is nested too deeply", self._peek())
        token = self._next()
        kind = token.kind
        if kind in (TokenKind.STRING, TokenKind.NUMBER):
            return token.value
        if kind is TokenKind.REGEX:
            return self._regex(token)
        if token.is_punct("{"):
            return self._object(depth + 1)
        if token.is_punct("["):
            return self._sequence("]", depth + 1)
        if token.is_punct("-") or token.is_punct("+"):
            return self._signed(token)
        if kind is TokenKind.IDENT:
            return self._identifier_value(token, depth)
        raise self._error(f"Unexpected {token.describe()}", token)

    def _object(self, depth: int) -> dict[str, Any]:
        result: dict[str, Any] = {}
        while True:
            if self._accept_punct("}"):
                return result
            key = self._key()
            self._expect_punct(":", f"Expected ':' after field name {key!r}")
            result[key] = self._value(depth)
            if self._accept_punct(","):
                continue
            self._expect_punct("}", "Expected ',' or '}'")
            return result

    def _key(self) -> str:
        token = self._next()
        if token.kind in (TokenKind.IDENT, TokenKind.STRING):
            return token.value
        if token.kind is TokenKind.NUMBER:
            value = token.value
            return str(int(value)) if isinstance(value, float) and value.is_integer() else str(value)
        raise self._error(f"Expected a field name but found {token.describe()}", token)

    def _signed(self, sign: Token) -> Any:
        token = self._next()
        if token.kind is TokenKind.NUMBER:
            value = token.value
        elif token.is_ident("Infinity"):
            value = math.inf
        else:
            raise self._error(f"Expected a number after '{sign.value}'", token)
        return -value if sign.value == "-" else value

    def _identifier_value(self, token: Token, depth: int) -> Any:
        name = token.value
        if name in _KEYWORD_VALUES:
            return _KEYWORD_VALUES[name]
        if name == "new":
            constructor = self._expect(TokenKind.IDENT, "Expected a constructor name after 'new'")
            return self._construct(constructor, depth)
        if self._peek().is_punct("("):
            return self._construct(token, depth)
        raise self._error(f"Unknown identifier '{name}'. Variables are not supported; write the value itself "
                          "(strings need quotes)", token)

    def _construct(self, token: Token, depth: int) -> Any:
        constructor = self._constructors.get(token.value)
        if constructor is None:
            supported = ", ".join(self._constructors.names())
            raise self._error(f"Unknown function '{token.value}'. Supported: {supported}", token)
        self._expect_punct("(", f"Expected '(' after {token.value}")
        args = self._sequence(")", depth + 1)
        try:
            return constructor.build(args, self._now)
        except ValueError as exc:
            raise self._error(str(exc), token) from exc

    def _regex(self, token: Token) -> Regex:
        pattern, flags = token.value
        unknown = sorted(set(flags) - _REGEX_FLAGS)
        if unknown:
            raise self._error(f"Regular-expression flag '{unknown[0]}' is not supported "
                              "(MongoDB accepts i, m, s, x and u)", token)
        regex = Regex(pattern, "".join(sorted(set(flags))))
        try:
            regex.try_compile()
        except re.error as exc:
            raise self._error(f"Invalid regular expression: {exc.msg}", token) from exc
        return regex

    # token helpers ----------------------------------------------------------
    def _peek(self, ahead: int = 0) -> Token:
        return self._tokens[min(self._index + ahead, len(self._tokens) - 1)]

    def _next(self) -> Token:
        token = self._peek()
        if token.kind is not TokenKind.EOF:
            self._index += 1
        return token

    def _accept_punct(self, char: str) -> bool:
        if self._peek().is_punct(char):
            self._index += 1
            return True
        return False

    def _expect_punct(self, char: str, message: str | None = None) -> Token:
        token = self._next()
        if not token.is_punct(char):
            raise self._error(message or f"Expected '{char}'", token, found=True)
        return token

    def _expect(self, kind: TokenKind, message: str) -> Token:
        token = self._next()
        if token.kind is not kind:
            raise self._error(message, token, found=True)
        return token

    def _error(self, message: str, token: Token, *, found: bool = False):
        if found:
            message = f"{message} but found {token.describe()}"
        return query_error(message, self._src, token.position)
