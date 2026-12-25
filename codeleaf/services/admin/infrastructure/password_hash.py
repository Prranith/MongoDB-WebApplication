"""Verifies Werkzeug-format password hashes with ``hashlib`` only.

Supported (the formats ``werkzeug.security.generate_password_hash`` writes):

* ``scrypt:N:r:p$salt$hex``          (``scrypt`` alone means N=2**15, r=8, p=1)
* ``pbkdf2:<digest>:<iterations>$salt$hex``

The salt is used as its UTF-8 text, exactly as Werkzeug does. Any malformed
or unsupported hash verifies as False rather than raising.
"""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Callable

_SCRYPT_DEFAULTS = (2**15, 8, 1)
_PBKDF2_DIGESTS = {"sha256", "sha512", "sha1"}
_MAX_SCRYPT_N = 2**20
_MAX_PBKDF2_ITERATIONS = 10_000_000


class WerkzeugHashVerifier:
    def __init__(self) -> None:
        self._schemes: dict[str, Callable[[list[str], str, str], str | None]] = {
            "scrypt": self._scrypt,
            "pbkdf2": self._pbkdf2,
        }

    def verify(self, encoded_hash: str, password: str) -> bool:
        try:
            method, salt, expected = encoded_hash.split("$", 2)
        except ValueError:
            return False
        name, *params = method.split(":")
        scheme = self._schemes.get(name)
        if scheme is None or not salt or not expected:
            return False
        try:
            actual = scheme(params, salt, password)
        except (ValueError, TypeError, OverflowError, MemoryError):
            return False
        return actual is not None and hmac.compare_digest(actual, expected)

    @staticmethod
    def _scrypt(params: list[str], salt: str, password: str) -> str | None:
        if params and len(params) != 3:
            return None
        n, r, p = (int(x) for x in params) if params else _SCRYPT_DEFAULTS
        if not (1 < n <= _MAX_SCRYPT_N and r > 0 and p > 0):
            return None
        return hashlib.scrypt(password.encode(), salt=salt.encode(), n=n, r=r, p=p,
                              maxmem=132 * n * r * p).hex()

    @staticmethod
    def _pbkdf2(params: list[str], salt: str, password: str) -> str | None:
        if len(params) != 2 or params[0] not in _PBKDF2_DIGESTS:
            return None
        iterations = int(params[1])
        if not 0 < iterations <= _MAX_PBKDF2_ITERATIONS:
            return None
        return hashlib.pbkdf2_hmac(params[0], password.encode(), salt.encode(), iterations).hex()
