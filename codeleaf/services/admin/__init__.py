"""Admin: the operations console (admin identity, audit trail, live settings).

Administrators are a separate identity from application users. The console
reads and acts on other services only through their ``*Admin`` contracts, so
each section degrades to ``503 SERVICE_UNAVAILABLE`` when the service behind
it is not enabled.
"""
