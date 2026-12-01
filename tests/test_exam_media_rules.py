"""Question media: raster images only, and removing an image twice is harmless."""

import pytest

from services.exam.media_service import QuestionMediaService


@pytest.mark.parametrize("content_type", ["video/mp4", "image/svg+xml", "text/html", ""])
def test_only_raster_images_are_accepted(content_type):
    with pytest.raises(ValueError, match="PNG, JPEG, GIF or WebP"):
        QuestionMediaService.finalize_upload("12345678901", "q1", "upl-1", "file", content_type, 1)


def test_removing_an_unknown_or_already_removed_image_is_not_an_error():
    assert QuestionMediaService.delete("12345678901", "65f0000000000000000000aa") == {"id": "65f0000000000000000000aa", "deleted": False}
    assert QuestionMediaService.delete("12345678901", "harness-img")["deleted"] is False
