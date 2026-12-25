"""Password hashes in the werkzeug string format, implemented with hashlib.

Existing accounts were created by werkzeug, so stored hashes look like
``scrypt:32768:8:1$<salt>$<hex>`` or ``pbkdf2:sha256:600000$<salt>$<hex>``.
This adapter verifies both and creates new hashes in the scrypt format,
without depending on werkzeug. Each method is a :class:`HashScheme`
strategy; supporting another one is a new entry in the registry (Strategy +
Registry).

Stored parameters are bounded (scrypt ``N``, pbkdf2 iterations and digest), so
a malformed or hostile stored hash cannot request unbounded work: it simply
verifies as False.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import string
from collections.abc import Sequence
from typing import Protocol

_SALT_CHARS = string.ascii_letters + string.digits


class HashScheme(Protocol):
    name: str

    def derive(self, password: bytes, salt: bytes, args: Sequence[str]) -> str:
        """Hex digest for ``password`` with ``salt`` and the method's arguments."""


class ScryptScheme:
    name = "scrypt"
    DEFAULT = (2 ** 15, 8, 1)
    MAX_N = 2 ** 20

    def derive(self, password: bytes, salt: bytes, args: Sequence[str]) -> str:
        if len(args) not in (0, 3):
            raise ValueError("scrypt takes N:r:p or no arguments")
        n, r, p = (int(a) for a in args) if args else self.DEFAULT
        if not (1 < n <= self.MAX_N and r > 0 and p > 0):
            raise ValueError("scrypt parameters out of range")
        return hashlib.scrypt(password, salt=salt, n=n, r=r, p=p, maxmem=132 * n * r * p, dklen=64).hex()


class Pbkdf2Scheme:
    name = "pbkdf2"
    DEFAULT_DIGEST = "sha256"
    DEFAULT_ITERATIONS = 600_000
    DIGESTS = frozenset({"sha1", "sha256", "sha512"})
    MAX_ITERATIONS = 10_000_000

    def derive(self, password: bytes, salt: bytes, args: Sequence[str]) -> str:
        digest = args[0] if args else self.DEFAULT_DIGEST
        iterations = int(args[1]) if len(args) > 1 else self.DEFAULT_ITERATIONS
        if digest not in self.DIGESTS or not 0 < iterations <= self.MAX_ITERATIONS:
            raise ValueError("pbkdf2 parameters out of range")
        return hashlib.pbkdf2_hmac(digest, password, salt, iterations).hex()


class WerkzeugCompatibleHasher:
    def __init__(self, schemes: Sequence[HashScheme] = (ScryptScheme(), Pbkdf2Scheme()), *,
                 method: str = "scrypt:32768:8:1", salt_length: int = 16) -> None:
        self._schemes = {scheme.name: scheme for scheme in schemes}
        self._method = method
        self._salt_length = salt_length
        if self._parse_method(method)[0] is None:
            raise ValueError(f"Unsupported hash method {method!r}")

    def hash(self, password: str) -> str:
        salt = "".join(secrets.choice(_SALT_CHARS) for _ in range(self._salt_length))
        scheme, args = self._parse_method(self._method)
        return f"{self._method}${salt}${scheme.derive(password.encode(), salt.encode(), args)}"

    def verify(self, stored_hash: str, password: str) -> bool:
        try:
            method, salt, expected = (stored_hash or "").split("$", 2)
        except ValueError:
            return False
        scheme, args = self._parse_method(method)
        if scheme is None or not salt or not expected:
            return False
        try:
            actual = scheme.derive((password or "").encode(), salt.encode(), args)
        except (ValueError, TypeError, OverflowError, MemoryError):
            return False
        return hmac.compare_digest(actual, expected)

    def needs_rehash(self, stored_hash: str) -> bool:
        return not (stored_hash or "").startswith(self._method + "$")

    def _parse_method(self, method: str) -> tuple[HashScheme | None, list[str]]:
        name, *args = method.split(":")
        return self._schemes.get(name), args
