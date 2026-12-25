"""Links that emails point at. All are empty when no public URL is configured."""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import quote

from codeleaf.common.clock import Clock
from codeleaf.common.ids import hmac_hex

ARCHIVE_LINK_SECONDS = 24 * 60 * 60


@dataclass(frozen=True)
class SignedLink:
    url: str
    expires_at: int  # unix seconds


class AppLinks:
    def __init__(self, public_base_url: str, secret_key: str, clock: Clock) -> None:
        self._base = public_base_url.rstrip("/")
        self._secret = secret_key
        self._clock = clock

    def page(self, path: str) -> str:
        return f"{self._base}{path}" if self._base else ""

    def invite(self, room_id: str) -> str:
        return self.page(f"/j/{quote(room_id, safe='')}")

    def dashboard(self) -> str:
        return self.page("/exams")

    def support(self) -> list[tuple[str, str]]:
        if not self._base:
            return []
        return [("Help & FAQ", self.page("/faq")), ("Contact support", self.page("/contact")),
                ("Privacy", self.page("/privacy")), ("Terms", self.page("/terms"))]

    def exam_archive(self, room_id: str) -> SignedLink | None:
        """Signed download link; the exam service verifies exactly this format."""
        if not self._base:
            return None
        expires = int(self._clock.timestamp()) + ARCHIVE_LINK_SECONDS
        signature = hmac_hex(self._secret, f"exam-archive:{room_id}:{expires}")
        return SignedLink(url=f"{self._base}/api/v1/exams/{quote(room_id, safe='')}/archive/download"
                              f"?exp={expires}&sig={signature}", expires_at=expires)
