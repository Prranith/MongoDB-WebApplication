"""Web: serves the browser application and static content from ``WEB_ROOT``.

Only GET/HEAD; mounted last so every API route wins. Unknown ``/api/...``
paths stay JSON 404s; every other unknown path gets the SPA shell so the
browser router can handle it.
"""
