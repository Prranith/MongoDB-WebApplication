"""Execution domain values: language labels, run limits and the prewarm policy."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

from codeleaf.contracts.execution import Language

LABELS: dict[Language, str] = {
    Language.PYTHON: "Python",
    Language.C: "C",
    Language.CPP: "C++",
    Language.JAVA: "Java",
    Language.JAVASCRIPT: "JavaScript",
}


def label(language: Language) -> str:
    return LABELS.get(language, language.value)


@dataclass(frozen=True)
class RunLimits:
    run_timeout: float = 10.0          # wall time per test case
    compile_timeout: float = 25.0      # compile + link (or JVM start) budget
    output_limit: int = 1 << 20        # stdout + stderr bytes per run


class PrewarmMode(str, Enum):
    AUTO = "auto"          # each runtime decides (cheap ones warm, expensive ones only when precompiled)
    NONE = "none"
    EXPLICIT = "explicit"  # exactly the listed languages


@dataclass(frozen=True)
class PrewarmPolicy:
    mode: PrewarmMode = PrewarmMode.AUTO
    languages: tuple[Language, ...] = ()

    @classmethod
    def parse(cls, raw: str) -> PrewarmPolicy:
        """``auto`` | ``none`` | ``all`` | comma list such as ``python,java``."""
        value = (raw or "").strip().lower()
        if value in {"", "0", "none", "off", "false", "no"}:
            return cls(PrewarmMode.NONE)
        if value == "auto":
            return cls(PrewarmMode.AUTO)
        if value == "all":
            return cls(PrewarmMode.EXPLICIT, tuple(Language))
        chosen: list[Language] = []
        for part in value.split(","):
            try:
                language = Language.parse(part)
            except ValueError:
                continue
            if language not in chosen:
                chosen.append(language)
        return cls(PrewarmMode.EXPLICIT, tuple(chosen)) if chosen else cls(PrewarmMode.NONE)
