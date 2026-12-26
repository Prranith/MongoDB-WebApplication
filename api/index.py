"""Vercel entry point: the whole CodeLeaf platform as one ASGI app.

Every service is a module inside the ``codeleaf`` package; ``create_app``
composes the ones named in ``CODELEAF_SERVICES`` (all by default). Vercel's
Python runtime serves the module-level ``app``.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from codeleaf.app import create_app  # noqa: E402
from codeleaf.app.vercel import OriginalPathMiddleware  # noqa: E402

# Vercel serves static files first and hands the function the requested path in a query
# parameter (see codeleaf/app/vercel.py); the middleware puts it back for the app.
app = OriginalPathMiddleware(create_app())
