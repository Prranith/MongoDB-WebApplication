from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from codeleaf.common.config import Env

BUNDLED_DATA_DIR = Path(__file__).resolve().parent / "data"


@dataclass(frozen=True)
class DatasetsConfig:
    data_dir: Path = BUNDLED_DATA_DIR

    @classmethod
    def from_env(cls, env: Env) -> "DatasetsConfig":
        # An operator may point at another directory of EJSON files (one
        # collection per file); by default the bundled datasets are served.
        configured = env.raw("DATASETS_DIR")
        return cls(data_dir=Path(configured) if configured else BUNDLED_DATA_DIR)
