"""How a program's output is compared with the expected output."""

from __future__ import annotations

from typing import Protocol


class OutputComparator(Protocol):
    def matches(self, actual: str, expected: str) -> bool:
        """True when ``actual`` is an acceptable rendering of ``expected``."""


class WhitespaceTolerantComparator:
    """Ignores the formatting differences students cannot reasonably see.

    Both sides are normalised the same way: ``\\r\\n``/``\\r`` become ``\\n``,
    trailing whitespace is stripped from every line, blank lines are dropped
    and the whole text is trimmed. Everything else (including leading spaces
    inside a line after the first) must match exactly.
    """

    def matches(self, actual: str, expected: str) -> bool:
        return self.normalise(actual) == self.normalise(expected)

    @staticmethod
    def normalise(text: str) -> str:
        unified = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
        lines = (line.rstrip() for line in unified.split("\n"))
        return "\n".join(line for line in lines if line).strip()
