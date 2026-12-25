"""How secrets are stored: only digests, never the codes or tokens themselves."""

from __future__ import annotations

from codeleaf.common.ids import hmac_hex, sha256_hex


class TokenDigests:
    """Keyed digests for one-time codes and reset tokens (HMAC-SHA256 with the
    application secret), plain SHA-256 for session ids (128+ bits of entropy
    need no key, and the stored id matches existing session records)."""

    def __init__(self, secret_key: str) -> None:
        if not secret_key:
            raise ValueError("A secret key is required to hash verification codes")
        self._secret = secret_key

    def verification_code(self, email: str, code: str) -> str:
        return hmac_hex(self._secret, f"signup-code:{email}:{code}")

    def reset_token(self, token: str) -> str:
        return hmac_hex(self._secret, f"password-reset:{token}")

    @staticmethod
    def session_id(token: str) -> str:
        return sha256_hex(token)
