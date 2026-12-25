"""Tolerant parsing of the model's reply.

Models sometimes wrap JSON in markdown fences or add prose around it. Try the
whole reply (fences stripped), then the outermost ``{...}``; if neither is a
JSON object, the raw text becomes the suggestion so the user still sees it.
"""

from __future__ import annotations

import json
import re
from typing import Any

from codeleaf.services.assistant.domain.model import LineNote, ReviewContent

_FENCES = re.compile(r"^```[a-zA-Z0-9_-]*\s*|\s*```$")
_LINE_PREFIX = re.compile(r"^\s*(?:line|ln|l)\.?\s*(\d{1,6})\s*[:\-\u2013\u2014)]\s*(.+)$", re.IGNORECASE | re.DOTALL)
MAX_NOTES = 100
MAX_NOTE_CHARS = 1000


def extract_json_object(text: str) -> dict[str, Any] | None:
    cleaned = _FENCES.sub("", (text or "").strip())
    for candidate in (cleaned, _outermost_braces(cleaned)):
        if not candidate:
            continue
        try:
            value = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict):
            return value
    return None


def _outermost_braces(text: str) -> str:
    start, end = text.find("{"), text.rfind("}")
    return text[start:end + 1] if 0 <= start < end else ""


class ReviewParser:
    def parse(self, raw: str, *, auto_fix: bool) -> ReviewContent:
        data = extract_json_object(raw)
        if data is None:
            return ReviewContent(summary="AI review", suggestion=(raw or "").strip())
        return ReviewContent(
            summary=_text(data.get("summary")),
            suggestion=_text(data.get("suggestion")),
            corrected_code=_text(data.get("corrected_code", data.get("correctedCode"))) if auto_fix else "",
            line_notes=tuple(_notes(data.get("line_notes", data.get("lineNotes")))),
        )


def _text(value: Any) -> str:
    if value is None:
        return ""
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def _notes(value: Any) -> list[LineNote]:
    if not isinstance(value, list):
        return []
    notes = [note for note in (_note(item) for item in value[:MAX_NOTES]) if note is not None]
    return notes


def _note(item: Any) -> LineNote | None:
    if isinstance(item, dict):
        note = _text(item.get("note") or item.get("message") or item.get("text")).strip()
        return LineNote(_line_number(item.get("line")), note[:MAX_NOTE_CHARS]) if note else None
    if isinstance(item, str) and item.strip():
        match = _LINE_PREFIX.match(item)
        if match:
            return LineNote(int(match.group(1)), match.group(2).strip()[:MAX_NOTE_CHARS])
        return LineNote(None, item.strip()[:MAX_NOTE_CHARS])
    return None


def _line_number(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip()) or None
    return None
