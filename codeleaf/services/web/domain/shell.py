"""Rendering the app shell for one screen (pure string work, no I/O)."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from codeleaf.services.web.domain.routes import ShellRoute

INDEXED_ROBOTS = ('<meta name="robots" content="index, follow, max-image-preview:large, '
                  'max-snippet:-1, max-video-preview:-1"/>')
NOINDEX_ROBOTS = '<meta name="robots" content="noindex,follow"/>'
SITE_ORIGIN = "https://codeleaf-org.vercel.app"
CANONICAL_ROOT = f'<link rel="canonical" href="{SITE_ORIGIN}/"/>'


def _script_json(value: Any) -> str:
    """JSON that is safe inside a <script> element."""
    return json.dumps(value, separators=(",", ":")).replace("<", "\\u003c")


def render_shell(html: str, route: ShellRoute, globals_: Mapping[str, Any] | None = None) -> str:
    """The shell with ``window.__CODELEAF_ROUTE`` (and any extra globals) set before </head>.

    A content page shown inside the workspace keeps the public page as its
    canonical URL and is not indexed itself.
    """
    if route.content:
        html = html.replace(INDEXED_ROBOTS, NOINDEX_ROBOTS, 1)
        html = html.replace(CANONICAL_ROOT, f'<link rel="canonical" href="{SITE_ORIGIN}{route.content}"/>', 1)
    scripts = [f"<script>window.__CODELEAF_ROUTE = {_script_json(route.bootstrap())};</script>"]
    scripts += [f"<script>window.{name} = {_script_json(value)};</script>" for name, value in (globals_ or {}).items()]
    return html.replace("</head>", "".join(scripts) + "</head>", 1)
