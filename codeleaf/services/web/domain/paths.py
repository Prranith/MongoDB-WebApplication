"""A browser request path, validated before it can name a file."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import PurePosixPath

_FORBIDDEN_CHARS = ("\\", "\x00", ":")


class UnsafePath(ValueError):
    """The path tries to leave the web root or reach a hidden file."""


@dataclass(frozen=True)
class RequestPath:
    """URL path segments without leading/trailing slashes (``()`` is ``/``).

    Rejects ``..``, ``.``, dotfiles/dot-directories, backslashes, drive
    letters and NUL bytes, so a valid value can never escape the root.
    """

    segments: tuple[str, ...]

    @classmethod
    def parse(cls, raw: str) -> RequestPath:
        segments = tuple(part for part in raw.split("/") if part)
        for part in segments:
            if part.startswith(".") or any(ch in part for ch in _FORBIDDEN_CHARS):
                raise UnsafePath(raw)
        return cls(segments)

    @property
    def is_root(self) -> bool:
        return not self.segments

    @property
    def text(self) -> str:
        return "/".join(self.segments)

    @property
    def relative(self) -> PurePosixPath:
        return PurePosixPath(*self.segments) if self.segments else PurePosixPath(".")

    @property
    def suffix(self) -> str:
        return PurePosixPath(self.segments[-1]).suffix.lower() if self.segments else ""

    def under(self, first: str) -> RequestPath | None:
        """The rest of the path when it starts with ``first``, else None."""
        if self.segments and self.segments[0] == first:
            return RequestPath(self.segments[1:])
        return None
