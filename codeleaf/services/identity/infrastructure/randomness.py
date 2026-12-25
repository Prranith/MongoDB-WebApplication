"""Cryptographically secure tokens and codes."""

from __future__ import annotations

import secrets

from codeleaf.common.ids import secure_token


class SystemSecrets:
    def session_token(self) -> str:
        return secure_token(32)

    def verification_code(self) -> str:
        return f"{secrets.randbelow(1_000_000):06d}"

    def reset_token(self) -> str:
        return secure_token(48)
