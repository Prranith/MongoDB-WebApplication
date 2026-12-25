from __future__ import annotations

import hashlib

import pytest

from codeleaf.common.security import Principal
from codeleaf.app.testing import Harness
from codeleaf.contracts.events import ExamPurged
from codeleaf.contracts.media import MediaLibrary, MediaScopes
from codeleaf.services.media.domain.model import MB

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
JPEG = b"\xff\xd8\xff\xe0" + b"\x01" * 100
GIF = b"GIF89a" + b"\x02" * 100
WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x03" * 100
SVG = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"

OWNER, VIEWER, STRANGER = "owner", "viewer", "stranger"


class FakePolicy:
    """Owner uploads and views; viewer only views; others nothing."""

    def can_upload(self, principal: Principal, scope_id: str) -> bool:
        return principal.user_id == OWNER

    def can_view(self, principal: Principal, scope_id: str) -> bool:
        return principal.user_id in (OWNER, VIEWER)


@pytest.fixture
def harness() -> Harness:
    h = Harness(services=["media"])
    scopes = h.container.resolve(MediaScopes)
    scopes.register("test", FakePolicy())
    scopes.register("exam", FakePolicy())
    return h


def upload(harness: Harness, data: bytes, *, user: str = OWNER, kind: str = "test", scope_id: str = "s1",
           name: str = "pic.png", content_type: str = "image/png"):
    client = harness.login_as(user)
    return client.post("/api/v1/media", data={"scopeKind": kind, "scopeId": scope_id},
                       files={"file": (name, data, content_type)})


def start(harness: Harness, size: int, *, user: str = OWNER, content_type: str = "image/png"):
    return harness.login_as(user).post("/api/v1/media/uploads", json={
        "scopeKind": "test", "scopeId": "s1", "filename": "big.png", "contentType": content_type, "size": size})


# Direct upload ------------------------------------------------------------------
@pytest.mark.parametrize("data, mime", [(PNG, "image/png"), (JPEG, "image/jpeg"), (GIF, "image/gif"),
                                        (WEBP, "image/webp")])
def test_raster_images_are_stored_with_their_sniffed_type(harness: Harness, data: bytes, mime: str) -> None:
    response = upload(harness, data, content_type="application/octet-stream")

    assert response.status_code == 201
    body = response.json()
    assert body["mimeType"] == mime and body["size"] == len(data)
    assert body["url"] == f"/api/v1/media/{body['id']}"
    assert (body["scopeKind"], body["scopeId"], body["name"]) == ("test", "s1", "pic.png")


@pytest.mark.parametrize("data", [SVG, b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 50, b"plain text"])
def test_svg_video_and_other_types_are_refused_even_when_labelled_as_images(harness: Harness, data: bytes) -> None:
    response = upload(harness, data, content_type="image/png")
    assert response.status_code == 422


def test_direct_uploads_over_two_megabytes_are_refused(harness: Harness) -> None:
    response = upload(harness, PNG + b"\x00" * (2 * MB))
    assert response.status_code == 413 and response.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_filenames_are_reduced_to_a_safe_name(harness: Harness) -> None:
    body = upload(harness, PNG, name="..\\..\\etc/pass.png").json()
    assert body["name"] == "pass.png"


def test_upload_needs_the_scope_policy_and_a_known_scope(harness: Harness) -> None:
    assert upload(harness, PNG, user=VIEWER).status_code == 403
    assert upload(harness, PNG, kind="unknown").status_code == 404
    assert upload(harness, PNG, kind="Bad Kind!").status_code == 422
    anonymous = harness.anonymous().post("/api/v1/media", data={"scopeKind": "test", "scopeId": "s1"},
                                         files={"file": ("a.png", PNG, "image/png")})
    assert anonymous.status_code == 401


# Download and delete ------------------------------------------------------------
def test_download_streams_bytes_with_safe_headers(harness: Harness) -> None:
    media_id = upload(harness, PNG).json()["id"]
    response = harness.login_as(VIEWER).get(f"/api/v1/media/{media_id}")

    assert response.status_code == 200
    assert response.content == PNG
    assert response.headers["content-type"] == "image/png"
    assert response.headers["cache-control"] == "private, max-age=3600"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["etag"] == f'"{hashlib.sha256(PNG).hexdigest()}"'


def test_download_honours_if_none_match(harness: Harness) -> None:
    media_id = upload(harness, PNG).json()["id"]
    client = harness.login_as(VIEWER)
    etag = client.get(f"/api/v1/media/{media_id}").headers["etag"]
    assert client.get(f"/api/v1/media/{media_id}", headers={"If-None-Match": etag}).status_code == 304


def test_download_needs_view_permission(harness: Harness) -> None:
    media_id = upload(harness, PNG).json()["id"]
    assert harness.login_as(STRANGER).get(f"/api/v1/media/{media_id}").status_code == 403
    assert harness.login_as(OWNER).get("/api/v1/media/not-an-id").status_code == 404
    assert harness.login_as(OWNER).get(f"/api/v1/media/{'0' * 32}").status_code == 404


def test_delete_is_idempotent_and_needs_upload_permission(harness: Harness) -> None:
    media_id = upload(harness, PNG).json()["id"]
    assert harness.login_as(VIEWER).delete(f"/api/v1/media/{media_id}").status_code == 403

    owner = harness.login_as(OWNER)
    assert owner.delete(f"/api/v1/media/{media_id}").status_code == 204
    assert owner.delete(f"/api/v1/media/{media_id}").status_code == 204
    assert owner.get(f"/api/v1/media/{media_id}").status_code == 404


# Chunked upload -----------------------------------------------------------------
def test_chunked_upload_assembles_the_chunks(harness: Harness) -> None:
    image = PNG + bytes(range(256)) * (5 * 4096)  # ~5 MB -> 3 chunks
    session = start(harness, len(image)).json()
    assert session["chunkSize"] == 2 * MB and session["maxBytes"] == 30 * MB
    owner = harness.login_as(OWNER)
    size = session["chunkSize"]
    pieces = [image[i:i + size] for i in range(0, len(image), size)]
    for seq in reversed(range(len(pieces))):  # any order
        put = owner.put(f"/api/v1/media/uploads/{session['uploadId']}/chunks/{seq}", content=pieces[seq])
        assert put.status_code == 200 and put.json() == {"seq": seq, "size": len(pieces[seq])}

    done = owner.post(f"/api/v1/media/uploads/{session['uploadId']}/complete", json={"totalChunks": len(pieces)})
    assert done.status_code == 201
    ref = done.json()
    assert ref["size"] == len(image) and ref["mimeType"] == "image/png" and ref["name"] == "big.png"
    assert owner.get(ref["url"]).content == image
    # The session is consumed.
    assert owner.post(f"/api/v1/media/uploads/{session['uploadId']}/complete",
                      json={"totalChunks": len(pieces)}).status_code == 404


def test_incomplete_uploads_cannot_be_completed_and_keep_their_chunks(harness: Harness) -> None:
    image = PNG + b"\x01" * (3 * MB)
    upload_id = start(harness, len(image)).json()["uploadId"]
    owner = harness.login_as(OWNER)
    owner.put(f"/api/v1/media/uploads/{upload_id}/chunks/0", content=image[:2 * MB])

    early = owner.post(f"/api/v1/media/uploads/{upload_id}/complete", json={"totalChunks": 2})
    assert early.status_code == 422 and "received 1 of 2" in early.json()["error"]["message"]

    owner.put(f"/api/v1/media/uploads/{upload_id}/chunks/1", content=image[2 * MB:])
    assert owner.post(f"/api/v1/media/uploads/{upload_id}/complete", json={"totalChunks": 2}).status_code == 201


def test_chunk_rules(harness: Harness) -> None:
    upload_id = start(harness, 3 * MB).json()["uploadId"]
    owner = harness.login_as(OWNER)
    url = f"/api/v1/media/uploads/{upload_id}/chunks"

    assert owner.put(f"{url}/0", content=SVG).status_code == 422             # first chunk must be an image
    assert owner.put(f"{url}/0", content=PNG + b"\x00" * (2 * MB)).status_code == 413  # chunk too big
    assert owner.put(f"{url}/2", content=PNG).status_code == 422             # beyond the declared size
    assert owner.put(f"{url}/0", content=b"").status_code == 422
    assert harness.login_as(STRANGER).put(f"{url}/0", content=PNG).status_code == 404  # not their session


def test_starting_an_upload_validates_the_declaration(harness: Harness) -> None:
    assert start(harness, 31 * MB).status_code == 413
    assert start(harness, 100, content_type="image/svg+xml").status_code == 422
    assert start(harness, 100, user=VIEWER).status_code == 403


def test_declared_size_must_match_what_was_sent(harness: Harness) -> None:
    upload_id = start(harness, len(PNG) + 10).json()["uploadId"]
    owner = harness.login_as(OWNER)
    owner.put(f"/api/v1/media/uploads/{upload_id}/chunks/0", content=PNG)
    assert owner.post(f"/api/v1/media/uploads/{upload_id}/complete", json={"totalChunks": 1}).status_code == 422


def test_an_upload_may_leave_its_size_open_and_choose_its_id(harness: Harness) -> None:
    owner = harness.login_as(OWNER)
    upload_id = "ab" * 16
    body = {"scopeKind": "test", "scopeId": "s1", "filename": "big.png", "contentType": "image/png",
            "uploadId": upload_id}
    first = owner.post("/api/v1/media/uploads", json=body)
    assert first.status_code == 201 and first.json()["uploadId"] == upload_id
    image = PNG + b"\x01" * (2 * MB)
    owner.put(f"/api/v1/media/uploads/{upload_id}/chunks/0", content=image[:2 * MB])
    # Starting again with the same id returns the same session (its chunks are kept).
    assert owner.post("/api/v1/media/uploads", json=body).json()["uploadId"] == upload_id
    owner.put(f"/api/v1/media/uploads/{upload_id}/chunks/1", content=image[2 * MB:])
    # Someone else cannot take over the id.
    assert harness.login_as(VIEWER).post("/api/v1/media/uploads", json=body).status_code in (403, 404)

    done = owner.post(f"/api/v1/media/uploads/{upload_id}/complete", json={"totalChunks": 2})
    assert done.status_code == 201 and done.json()["size"] == len(image)
    assert owner.get(done.json()["url"]).content == image


def test_abort_drops_the_session_and_is_idempotent(harness: Harness) -> None:
    upload_id = start(harness, len(PNG)).json()["uploadId"]
    owner = harness.login_as(OWNER)
    owner.put(f"/api/v1/media/uploads/{upload_id}/chunks/0", content=PNG)

    assert harness.login_as(STRANGER).delete(f"/api/v1/media/uploads/{upload_id}").status_code == 404
    assert owner.delete(f"/api/v1/media/uploads/{upload_id}").status_code == 204
    assert owner.delete(f"/api/v1/media/uploads/{upload_id}").status_code == 204
    assert owner.post(f"/api/v1/media/uploads/{upload_id}/complete", json={"totalChunks": 1}).status_code == 404
    assert harness.mongo.database("codeleaf_media")["upload_chunks"].count_documents({}) == 0


def test_upload_sessions_expire_after_an_hour(harness: Harness) -> None:
    upload_id = start(harness, len(PNG)).json()["uploadId"]
    harness.clock.advance(3601)
    put = harness.login_as(OWNER).put(f"/api/v1/media/uploads/{upload_id}/chunks/0", content=PNG)
    assert put.status_code == 404


# Library contract, events and retention -------------------------------------
def test_library_describes_known_items_only(harness: Harness) -> None:
    media_id = upload(harness, PNG).json()["id"]
    refs = harness.container.resolve(MediaLibrary).describe([media_id, "0" * 32, "junk"])
    assert list(refs) == [media_id] and refs[media_id].url == f"/api/v1/media/{media_id}"


def test_purging_an_exam_deletes_its_media_and_pending_uploads(harness: Harness) -> None:
    kept = upload(harness, PNG, kind="exam", scope_id="22222222222").json()["id"]
    gone = upload(harness, PNG, kind="exam", scope_id="11111111111").json()["id"]
    pending = harness.login_as(OWNER).post("/api/v1/media/uploads", json={
        "scopeKind": "exam", "scopeId": "11111111111", "filename": "x.png", "contentType": "image/png",
        "size": len(PNG)}).json()["uploadId"]

    harness.events.publish(ExamPurged(room_id="11111111111"))

    owner = harness.login_as(OWNER)
    assert owner.get(f"/api/v1/media/{gone}").status_code == 404
    assert owner.get(f"/api/v1/media/{kept}").status_code == 200
    assert owner.put(f"/api/v1/media/uploads/{pending}/chunks/0", content=PNG).status_code == 404
    db = harness.mongo.database("codeleaf_media")
    assert db["media.files"].count_documents({"metadata.scopeId": "11111111111"}) == 0


def test_expired_media_is_hidden_and_swept_at_most_once_an_hour(harness: Harness) -> None:
    old = upload(harness, PNG).json()["id"]
    harness.clock.advance(31 * 24 * 3600)
    owner = harness.login_as(OWNER)
    assert owner.get(f"/api/v1/media/{old}").status_code == 404

    upload(harness, PNG)  # an upload triggers the sweep (31 days > 1 hour since the last)
    db = harness.mongo.database("codeleaf_media")
    assert db["media.files"].count_documents({"_id": old}) == 0
    assert db["media.chunks"].count_documents({"files_id": old}) == 0
    assert db["items"].count_documents({"_id": old}) == 0


def test_operators_list_a_scope_and_read_items_without_a_policy_check(harness: Harness) -> None:
    first = upload(harness, PNG, scope_id="room1").json()["id"]
    harness.clock.advance(1)
    second = upload(harness, JPEG, scope_id="room1", name="b.jpg").json()["id"]
    upload(harness, GIF, scope_id="room2")
    library = harness.container.resolve(MediaLibrary)

    assert [r.id for r in library.list_scope("test", "room1")] == [first, second]
    found = library.read(second)
    assert found is not None and found.ref.mime_type == "image/jpeg" and b"".join(found.content) == JPEG
    assert found.etag == hashlib.sha256(JPEG).hexdigest()
    assert library.read("0" * 32) is None and library.read("nope") is None
