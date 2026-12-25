"""Datasets domain: an immutable, named set of documents."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC
from typing import Any

import bson
from bson.codec_options import CodecOptions

_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")
_DECODE_OPTIONS = CodecOptions(tz_aware=True, tzinfo=UTC)


def is_valid_dataset_name(name: str) -> bool:
    return bool(_NAME.match(name))


@dataclass(frozen=True)
class Dataset:
    """A dataset frozen as BSON bytes.

    Holding encoded bytes (not dicts) makes the cached value truly immutable,
    and decoding yields a fresh deep copy on every read, so no caller can
    change what the next caller sees.
    """

    name: str
    encoded: tuple[bytes, ...]

    @classmethod
    def of(cls, name: str, documents: list[dict[str, Any]]) -> "Dataset":
        if not is_valid_dataset_name(name):
            raise ValueError(f"Invalid dataset name {name!r}")
        return cls(name=name, encoded=tuple(bson.encode(doc) for doc in documents))

    @property
    def document_count(self) -> int:
        return len(self.encoded)

    def documents(self) -> list[dict[str, Any]]:
        return [bson.decode(raw, codec_options=_DECODE_OPTIONS) for raw in self.encoded]
