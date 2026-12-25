"""Notification application errors shared by message builders and delivery policies."""

from __future__ import annotations


class NotificationSkipped(Exception):
    """The email cannot be built (exam, results or mentor address unavailable): nothing to send."""
