"""What a student may see of test data: sample details, errors, hidden reveals."""

from __future__ import annotations

from dataclasses import dataclass

ECHO_PLACEHOLDER = "(output not shown: it repeats the test input)"


def clip(text: str, limit: int) -> str:
    """At most ``limit`` characters of ``text``."""
    return str(text or "")[:max(0, limit)]


@dataclass(frozen=True)
class RevealPolicy:
    """Clips the expected and actual output of a revealed hidden case.

    The hidden *input* is never shown, and an output that repeats the input
    is withheld: otherwise a program that echoes stdin would turn the reveal
    into a way to read hidden inputs.
    """

    max_lines: int = 5
    max_chars: int = 200

    def clip(self, text: str) -> str:
        kept = "\n".join(str(text or "").splitlines()[:self.max_lines])
        return kept[:self.max_chars]

    def shown_output(self, actual: str, hidden_input: str) -> str:
        return ECHO_PLACEHOLDER if echoes_input(actual, hidden_input) else self.clip(actual)


def echoes_input(output: str, given: str) -> bool:
    """True when the output contains the input or any non-blank line of it."""
    text = str(given or "")
    out = str(output or "")
    if not text.strip():
        return False
    if text.strip() in out:
        return True
    return any(line.strip() and line.strip() in out for line in text.splitlines())
