"""Identifier rules shared by table building and SQL generation."""

from __future__ import annotations

import re

_UNSAFE = re.compile(r"[^a-zA-Z0-9_]")


def quote_identifier(name: str) -> str:
    """A safely double-quoted SQLite identifier."""
    if "\x00" in name:
        raise ValueError("Identifiers cannot contain NUL characters")
    return '"' + name.replace('"', '""') + '"'


def safe_name(name: object) -> str:
    """Lower-case ``[a-z0-9_]`` name for tables/columns built from row data (``"Students CSV"`` -> ``students_csv``)."""
    cleaned = _UNSAFE.sub("_", str(name)).strip("_") or "column"
    if cleaned[0].isdigit():
        cleaned = "c_" + cleaned
    return cleaned.lower()


def check_identifier(name: object, what: str) -> str:
    """Validate a client-supplied identifier kept verbatim (snapshot tables/columns)."""
    if not isinstance(name, str) or not name or len(name) > 128 or "\x00" in name:
        raise ValueError(f"Invalid {what} name {name!r}")
    if name.lower().startswith("sqlite_"):
        raise ValueError(f"{what.capitalize()} names may not start with sqlite_")
    return name
