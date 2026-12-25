"""Structured logging with request-scoped context.

Context (correlation id, user id, service) lives in ``contextvars`` so it is
safe across threads and async tasks and is merged into every log line.
"""

from __future__ import annotations

import logging
import sys

import structlog
from structlog.contextvars import bind_contextvars, clear_contextvars, merge_contextvars

_configured = False


def configure_logging(*, level: str = "INFO", json_logs: bool = False) -> None:
    global _configured
    if _configured:
        return
    _tolerate_unencodable_output()
    logging.basicConfig(format="%(message)s", stream=sys.stdout, level=getattr(logging, level, logging.INFO))
    renderer = structlog.processors.JSONRenderer() if json_logs else structlog.dev.ConsoleRenderer(colors=False)
    structlog.configure(
        processors=[
            merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            structlog.processors.StackInfoRenderer(),
            structlog.processors.format_exc_info,
            renderer,
        ],
        wrapper_class=structlog.make_filtering_bound_logger(getattr(logging, level, logging.INFO)),
        cache_logger_on_first_use=True,
    )
    _configured = True


def _tolerate_unencodable_output() -> None:
    """A Windows console on a legacy code page cannot print every character
    (names, e-mail text); escape those instead of failing the request."""
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if reconfigure is not None:
        try:
            reconfigure(errors="backslashreplace")
        except (ValueError, OSError):  # detached or unsupported stream
            pass


def get_logger(name: str) -> structlog.stdlib.BoundLogger:
    return structlog.get_logger(name)


def bind_request_context(**values: object) -> None:
    bind_contextvars(**{k: v for k, v in values.items() if v is not None})


def clear_request_context() -> None:
    clear_contextvars()
