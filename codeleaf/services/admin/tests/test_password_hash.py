from __future__ import annotations

import hashlib

import pytest

from codeleaf.services.admin.infrastructure.password_hash import WerkzeugHashVerifier
from codeleaf.services.admin.tests.fakes import pbkdf2_hash

verifier = WerkzeugHashVerifier()


def _scrypt_hash(password: str, salt: str, n: int = 1024, r: int = 8, p: int = 1) -> str:
    digest = hashlib.scrypt(password.encode(), salt=salt.encode(), n=n, r=r, p=p, maxmem=132 * n * r * p).hex()
    return f"scrypt:{n}:{r}:{p}${salt}${digest}"


def test_pbkdf2_hashes_verify() -> None:
    encoded = pbkdf2_hash("hunter2", salt="Ab12Cd34")

    assert verifier.verify(encoded, "hunter2")
    assert not verifier.verify(encoded, "hunter3")


def test_scrypt_hashes_verify() -> None:
    encoded = _scrypt_hash("hunter2", "Zz9")

    assert verifier.verify(encoded, "hunter2")
    assert not verifier.verify(encoded, "Hunter2")


@pytest.mark.parametrize("encoded", [
    "", "plain", "md5$salt$abc", "pbkdf2:sha256$salt$abc", "pbkdf2:whirlpool:10$salt$abc",
    "pbkdf2:sha256:-5$salt$abc", "scrypt:1:8:1$salt$abc", "scrypt:16:8$salt$abc", "pbkdf2:sha256:10$$abc",
])
def test_malformed_hashes_never_verify(encoded: str) -> None:
    assert verifier.verify(encoded, "anything") is False


def test_matches_werkzeug_when_available() -> None:
    security = pytest.importorskip("werkzeug.security")
    for method in ("pbkdf2:sha256:1000", "scrypt:1024:8:1"):
        encoded = security.generate_password_hash("s3cret", method=method)
        assert verifier.verify(encoded, "s3cret")
        assert not verifier.verify(encoded, "s3cret!")
