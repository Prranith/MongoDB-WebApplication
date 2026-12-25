from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Snippet:
    name: str
    prefix: str
    body: str
    description: str
    category: str = "General"
    tags: tuple[str, ...] = field(default_factory=tuple)
