"""Where runtime artifacts live and where they are unpacked.

Kept free of platform imports: ``scripts/precompile_runtimes.py`` uses it at
build time, before any application dependency is installed.
"""

from __future__ import annotations

import os
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

import codeleaf

REPO_ROOT = Path(codeleaf.__file__).resolve().parents[1]


def default_runtime_dir(configured: str | None = None) -> Path:
    return Path(configured) if configured else REPO_ROOT / "runtimes"


def default_cache_dir(configured: str | None = None) -> Path:
    return Path(configured) if configured else Path(tempfile.gettempdir()) / "codeleaf-runtimes"


@dataclass(frozen=True)
class RuntimePaths:
    runtime_dir: Path   # shipped artifacts (read-only on serverless hosts)
    cache_dir: Path     # writable scratch: unpacked archives, compiled modules, work dirs

    @property
    def precompiled_dir(self) -> Path:
        return self.runtime_dir / "precompiled"

    @property
    def modules_cache(self) -> Path:
        return self.cache_dir / "modules"

    def new_workdir(self, prefix: str) -> Path:
        root = self.cache_dir / "work"
        root.mkdir(parents=True, exist_ok=True)
        return Path(tempfile.mkdtemp(prefix=prefix, dir=str(root)))

    @classmethod
    def from_environ(cls, environ: Mapping[str, str] | None = None) -> RuntimePaths:
        """For standalone scripts; the service builds paths from its config."""
        source = os.environ if environ is None else environ
        return cls(default_runtime_dir(source.get("CODELEAF_RUNTIME_DIR") or None),
                   default_cache_dir(source.get("CODELEAF_RUNTIME_CACHE") or None))
