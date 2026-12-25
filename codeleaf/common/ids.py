"""Identifier and token generation."""

from __future__ import annotations

import hashlib
import hmac
import secrets
import uuid


def new_id(prefix: str = "") -> str:
    """A random, URL-safe identifier, optionally prefixed (``job_3f9a...``)."""
    value = uuid.uuid4().hex
    return f"{prefix}_{value}" if prefix else value


def short_hex(length: int = 12) -> str:
    return secrets.token_hex((length + 1) // 2)[:length]


def secure_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def sha256_hex(value: str | bytes) -> str:
    data = value.encode() if isinstance(value, str) else value
    return hashlib.sha256(data).hexdigest()


def hmac_hex(secret: str, message: str) -> str:
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())
