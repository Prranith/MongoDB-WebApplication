"""Response bodies the web service writes itself (it has no JSON models).

Both pages are self-contained: they must render even when nothing else in
the web root exists.
"""

from __future__ import annotations

_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>{title} | CodeLeaf</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#07100b;color:#e8f7ec;
font:16px/1.5 system-ui,sans-serif}}main{{max-width:32rem;padding:2rem;text-align:center}}
a{{color:#83e9b0}}</style></head>
<body><main><h1>{title}</h1><p>{message}</p><p><a href="/">Go to CodeLeaf</a></p></main></body></html>
"""

NOT_FOUND_PAGE = _PAGE.format(title="Page not found",
                              message="The page you asked for does not exist or has moved.")

NOT_BUILT_PAGE = _PAGE.format(title="CodeLeaf is being updated",
                              message="The web application has not been built for this deployment yet. "
                                      "Please try again in a few minutes.")
