"""Vercel entry point: the whole CodeLeaf platform as one ASGI app.

Every service is a module inside the ``codeleaf`` package; ``create_app``
composes the ones named in ``CODELEAF_SERVICES`` (all by default). Vercel's
Python runtime serves the module-level ``app``.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from codeleaf.app import create_app  # noqa: E402

app = create_app()
