from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import codeleaf
from codeleaf.common.config import Env

#: The repository root: the directory that contains the ``codeleaf`` package.
REPO_ROOT = Path(codeleaf.__file__).resolve().parents[1]


#: Pre-scaled images the optimized site uses (see ``domain/optimize.py``), kept in the repository.
DERIVED_DIR = Path(__file__).resolve().parent / "derived"


@dataclass(frozen=True)
class WebConfig:
    root: Path
    derived_dir: Path = DERIVED_DIR

    @classmethod
    def from_env(cls, env: Env) -> WebConfig:
        raw = env.raw("WEB_ROOT")
        return cls(root=Path(raw).expanduser() if raw else REPO_ROOT / "web")
