"""Brand images embedded in every email, read once per instance."""

from __future__ import annotations

import threading
from pathlib import Path

from codeleaf.contracts.notification import InlineImage
from codeleaf.services.notification.application.layout import LOGO_CID, WORDMARK_CID

ASSET_DIR = Path(__file__).resolve().parent / "assets"
DEFAULT_IMAGES = ((LOGO_CID, "codeleaf-email-logo.png"), (WORDMARK_CID, "codeleaf-email-wordmark.png"))


class FileBrandAssets:
    def __init__(self, directory: Path = ASSET_DIR, images: tuple[tuple[str, str], ...] = DEFAULT_IMAGES) -> None:
        self._directory = directory
        self._images = images
        self._loaded: tuple[InlineImage, ...] | None = None
        self._lock = threading.Lock()

    def inline_images(self) -> tuple[InlineImage, ...]:
        with self._lock:
            if self._loaded is None:
                loaded = []
                for content_id, filename in self._images:
                    try:
                        loaded.append(InlineImage(content_id, (self._directory / filename).read_bytes()))
                    except OSError:
                        continue  # a missing logo must not stop an email
                self._loaded = tuple(loaded)
            return self._loaded
