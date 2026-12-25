"""Literal constructors allowed in queries: ``new Date(...)``, ``ObjectId(...)``...

Each constructor is a Strategy registered by name, so supporting another BSON
helper means adding a class, not editing the parser.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import UTC, datetime, timedelta
from typing import Any, Callable, ClassVar, Iterable

from bson import Decimal128, ObjectId
from bson.errors import InvalidId
from bson.int64 import Int64

_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
_INT32 = (-(2**31), 2**31 - 1)
_INT64 = (-(2**63), 2**63 - 1)


class LiteralConstructor(ABC):
    names: ClassVar[tuple[str, ...]]

    @abstractmethod
    def build(self, args: list[Any], now: Callable[[], datetime]) -> Any:
        """Build the value or raise ``ValueError`` with a user-facing message."""


def _single(name: str, args: list[Any]) -> Any:
    if len(args) != 1:
        raise ValueError(f"{name}() takes exactly one argument")
    return args[0]


def _to_int(name: str, value: Any, bounds: tuple[int, int]) -> int:
    if isinstance(value, bool):
        raise ValueError(f"{name}() needs a number")
    try:
        number = int(value) if isinstance(value, (int, float)) else int(str(value).strip())
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name}() needs an integer, got {value!r}") from exc
    if not bounds[0] <= number <= bounds[1]:
        raise ValueError(f"{name}() value {number} is out of range")
    return number


def _millisecond_precision(moment: datetime) -> datetime:
    return moment.replace(microsecond=moment.microsecond // 1000 * 1000)


def parse_date_text(text: str) -> datetime:
    candidate = text.strip()
    if not candidate:
        raise ValueError("Date() needs a date string such as \"2024-01-31\"")
    try:
        moment = datetime.fromisoformat(candidate.replace("/", "-"))
    except ValueError as exc:
        raise ValueError(f"Invalid date {text!r}; use ISO-8601 such as \"2024-01-31T09:00:00Z\"") from exc
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC)


class DateConstructor(LiteralConstructor):
    """``Date``/``ISODate``: no args (now), epoch milliseconds, an ISO string,
    or JavaScript-style components (year, monthIndex, day, h, m, s, ms) in UTC."""

    names = ("Date", "ISODate")

    def build(self, args: list[Any], now: Callable[[], datetime]) -> Any:
        if not args:
            return _millisecond_precision(now())
        if len(args) == 1:
            return _millisecond_precision(self._from_one(args[0]))
        return self._from_components(args)

    @staticmethod
    def _from_one(value: Any) -> datetime:
        if isinstance(value, datetime):
            return value
        if isinstance(value, str):
            return parse_date_text(value)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            try:
                return _EPOCH + timedelta(milliseconds=value)
            except OverflowError as exc:
                raise ValueError("Date() value is out of range") from exc
        raise ValueError("Date() needs a string, a number of milliseconds, or date components")

    @staticmethod
    def _from_components(args: list[Any]) -> datetime:
        if len(args) > 7 or not all(isinstance(a, int) and not isinstance(a, bool) for a in args):
            raise ValueError("Date(year, monthIndex, day, hours, minutes, seconds, ms) needs integers")
        year, month_index, *rest = args
        day, hours, minutes, seconds, millis = (rest + [1, 0, 0, 0, 0][len(rest):])[:5]
        try:
            return datetime(year, month_index + 1, day, hours, minutes, seconds, millis * 1000, tzinfo=UTC)
        except ValueError as exc:
            raise ValueError(f"Invalid date components: {exc}") from exc


class ObjectIdConstructor(LiteralConstructor):
    names = ("ObjectId",)

    def build(self, args: list[Any], now: Callable[[], datetime]) -> Any:
        if not args:
            return ObjectId()
        value = _single("ObjectId", args)
        try:
            return ObjectId(str(value))
        except (InvalidId, TypeError) as exc:
            raise ValueError("ObjectId() needs a 24-character hexadecimal string") from exc


class NumberIntConstructor(LiteralConstructor):
    names = ("NumberInt", "Int32")

    def build(self, args: list[Any], now: Callable[[], datetime]) -> Any:
        return _to_int("NumberInt", _single("NumberInt", args) if args else 0, _INT32)


class NumberLongConstructor(LiteralConstructor):
    names = ("NumberLong", "Long")

    def build(self, args: list[Any], now: Callable[[], datetime]) -> Any:
        return Int64(_to_int("NumberLong", _single("NumberLong", args) if args else 0, _INT64))


class NumberDecimalConstructor(LiteralConstructor):
    names = ("NumberDecimal", "Decimal128")

    def build(self, args: list[Any], now: Callable[[], datetime]) -> Any:
        value = _single("NumberDecimal", args) if args else "0"
        if isinstance(value, bool) or not isinstance(value, (str, int, float)):
            raise ValueError("NumberDecimal() needs a number or numeric string")
        try:
            return Decimal128(str(value))
        except Exception as exc:  # noqa: BLE001 - bson raises several types for bad input
            raise ValueError(f"Invalid decimal {value!r}") from exc


class ConstructorRegistry:
    def __init__(self, constructors: Iterable[LiteralConstructor] = ()) -> None:
        self._by_name: dict[str, LiteralConstructor] = {}
        for constructor in constructors:
            self.register(constructor)

    @classmethod
    def default(cls) -> "ConstructorRegistry":
        return cls([DateConstructor(), ObjectIdConstructor(), NumberIntConstructor(), NumberLongConstructor(),
                    NumberDecimalConstructor()])

    def register(self, constructor: LiteralConstructor) -> None:
        for name in constructor.names:
            self._by_name[name] = constructor

    def get(self, name: str) -> LiteralConstructor | None:
        return self._by_name.get(name)

    def names(self) -> list[str]:
        return sorted(self._by_name)
