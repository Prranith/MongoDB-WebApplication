"""How the optimized site is laid out for a static CDN, and the routing that serves it.

The build (``scripts/build_web.py``) writes the site into an output folder
that Vercel serves from its CDN without starting the Python function:

* every file of the web root, unchanged (old URLs keep working);
* the rewritten pages (``index.html``, ``admin.html``, ``site-pages/*.html``);
* the fingerprinted files under ``_b/``;
* one pre-rendered shell per fixed app screen under ``_shell/`` (``/`` is
  ``index.html`` itself): the same HTML the app renders for that URL.

:func:`vercel_routing` is the matching ``routes`` of ``vercel.json``. It is generated from the same tables the app uses
(:data:`APP_ROUTES`, :data:`CONTENT_PAGES`, the cache policies), and a test
keeps the committed ``vercel.json`` equal to it. Screens whose HTML depends on
the URL or on data (``/j/<room>``, ``/meeting/<id>/<user>``,
``/<student>/submission``) and every API path fall through to the function.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from pathlib import PurePosixPath
from typing import Any

from codeleaf.services.web.domain import policies
from codeleaf.services.web.domain.optimize import ADMIN_PAGE, APP_PAGE, BUILT_DIR
from codeleaf.services.web.domain.routes import ADMIN_PREFIX, APP_ROUTES, CONTENT_PAGES

SHELL_DIR = "_shell"
#: Where every path no static file or rewrite answers goes: the Python function.
FUNCTION_DESTINATION = "/api/index.py"
#: The query parameter that carries the requested path to the function (restored by codeleaf/app/vercel.py).
ORIGINAL_PATH_PARAM = "__codeleaf_path"
#: Top-level folders whose files get each cache policy (the rest of the root is listed by name).
_IMMUTABLE_DIRS = ("assets", BUILT_DIR)
_CODE_DIRS = ("js", "css")


def shell_file(route_key: str) -> PurePosixPath:
    """The pre-rendered shell for an :data:`APP_ROUTES` key (``""`` is ``/``)."""
    return APP_PAGE if route_key == "" else PurePosixPath(SHELL_DIR, f"{route_key}.html")


def static_rewrites() -> list[dict[str, str]]:
    """Clean URLs answered by a static file: content pages, the admin console, the app screens."""
    rewrites = [{"source": f"/{url}", "destination": f"/{page}"} for url, page in CONTENT_PAGES.items()]
    rewrites.append({"source": f"/{ADMIN_PREFIX}", "destination": f"/{ADMIN_PAGE}"})
    rewrites += [{"source": f"/{key}", "destination": f"/{shell_file(key)}"} for key in APP_ROUTES if key]
    return rewrites


def vercel_routing(root_files: Iterable[str], *, tail: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """The ``routes`` of ``vercel.json``, in order.

    A route after the filesystem step reaches the function under its
    destination path (``/api/index.py``), so the catch-all carries the
    requested path in ``?__codeleaf_path=`` and ``codeleaf/app/vercel.py``
    puts it back before the app routes the request.

    1. header rules (``continue``) for paths only static files answer;
    2. clean URLs -> their static page (content pages, ``/admin``, the app screens);
    3. ``filesystem``: any file of the built site;
    4. everything else -> the function, carrying the requested path; or ``tail``
       instead (the split deployment sends it to the backend projects:
       ``codeleaf/app/topology.py``).

    ``root_files`` are the names of the files directly in the web root (listed
    by name, so a header rule never matches a path the function answers).
    """
    rewrites = static_rewrites()
    html_paths = ["/", f"/{APP_PAGE}", f"/{ADMIN_PAGE}"]
    headers = [
        _header(rf"/{folder}/.*", policies.IMMUTABLE) for folder in _IMMUTABLE_DIRS
    ] + [
        _header(rf"/{folder}/.*", policies.SHORT) for folder in _CODE_DIRS
    ] + [
        _header(rf"/{ADMIN_PREFIX}/.*\.js", policies.SHORT),
        _header(r"/site-pages/.*\.css", policies.SHORT),
        _header(r"/site-pages/.*\.html", policies.REVALIDATE, html=True),
        _header(rf"/{SHELL_DIR}/.*", policies.REVALIDATE, html=True),
    ]
    by_policy: dict[str, list[str]] = {}
    for name in sorted(root_files):
        if name.startswith(".") or f"/{name}" in html_paths:
            continue
        by_policy.setdefault(policies.cache_control(PurePosixPath(name)), []).append(name)
    for policy, names in by_policy.items():
        headers.append(_header("/(?:" + "|".join(re.escape(name) for name in names) + ")", policy))
    headers += [_header(re.escape(path), policies.REVALIDATE, html=True) for path in html_paths]
    pages = [{"src": _anchored(re.escape(rule["source"])), "dest": rule["destination"],
              "headers": _values(policies.REVALIDATE, html=True)} for rule in rewrites]
    if tail is None:
        tail = [{"src": "/(.*)", "dest": f"{FUNCTION_DESTINATION}?{ORIGINAL_PATH_PARAM}=$1"}]
    return {"routes": [*headers, *pages, {"handle": "filesystem"}, *tail]}


def _anchored(pattern: str) -> str:
    return f"^{pattern}$"


def _values(cache: str, *, html: bool = False) -> dict[str, str]:
    security = policies.HTML_SECURITY_HEADERS if html else policies.SECURITY_HEADERS
    return {"Cache-Control": cache, **security}


def _header(pattern: str, cache: str, *, html: bool = False) -> dict[str, Any]:
    return {"src": _anchored(pattern), "headers": _values(cache, html=html), "continue": True}
