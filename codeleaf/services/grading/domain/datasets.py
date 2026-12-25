"""Which names a query may use for the datasets it runs over."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

_UNSAFE = re.compile(r"[^a-z0-9_]")


def collection_aliases(dataset_keys: Sequence[str], dataset_names: Sequence[str]) -> dict[str, str]:
    """Extra names → the dataset key they refer to.

    A dataset is reachable by its key, the key in lower case, the key reduced
    to ``[a-z0-9_]``, and — when the question's ``dataset_names`` are not keys
    themselves — the i-th name refers to the i-th dataset. Existing keys are
    never shadowed and the first claim to a name wins.
    """
    keys = list(dataset_keys)
    taken = set(keys)
    aliases: dict[str, str] = {}

    def claim(alias: str, key: str) -> None:
        if alias and alias not in taken:
            taken.add(alias)
            aliases[alias] = key

    for index, name in enumerate(dataset_names):
        if name not in taken and index < len(keys):
            claim(name, keys[index])
    for key in keys:
        claim(key.lower(), key)
        claim(_UNSAFE.sub("", key.lower()), key)
    return aliases


def with_aliases(datasets: Mapping[str, Sequence[Mapping[str, Any]]],
                 dataset_names: Sequence[str]) -> dict[str, Sequence[Mapping[str, Any]]]:
    """``datasets`` plus every alias, sharing the same row sequences."""
    collections = dict(datasets)
    for alias, key in collection_aliases(list(datasets), dataset_names).items():
        collections[alias] = datasets[key]
    return collections
