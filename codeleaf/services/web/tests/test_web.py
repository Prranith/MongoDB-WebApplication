from __future__ import annotations

import os
from pathlib import Path, PurePosixPath

import pytest

from codeleaf.app.testing import Harness
from codeleaf.services.web.config import REPO_ROOT
from codeleaf.services.web.infrastructure.filesystem import LocalStaticFiles

HTML_HEADERS = {"x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin",
                "x-frame-options": "SAMEORIGIN"}


def _write(root: Path, relative: str, content: str | bytes) -> None:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode() if isinstance(content, str) else content)


@pytest.fixture
def web_root(tmp_path: Path) -> Path:
    root = tmp_path / "web"
    files = {
        "index.html": "<html>app shell</html>",
        "admin/index.html": "<html>admin shell</html>",
        "admin/console.js": "console.log('admin')",
        "assets/branding/logo.png": b"\x89PNG fake",
        "assets/.hidden": "hidden",
        "js/app.js": "export const app = 1;",
        "pages/about.html": "<html>about</html>",
        "pages/guides-sql-playground.html": "<html>sql guide</html>",
        "pages/site-pages.css": "body{}",
        "robots.txt": "User-agent: *",
        "sitemap.xml": "<urlset/>",
        ".env": "SECRET=1",
    }
    for relative, content in files.items():
        _write(root, relative, content)
    _write(tmp_path, "secret.txt", "outside the root")
    return root


def _client(root: Path, services: tuple[str, ...] = ("web",)):
    return Harness(services=list(services), env={"WEB_ROOT": str(root)}).client


def _assert_html(response, body: str) -> None:
    assert response.status_code == 200
    assert response.text == body
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-cache"
    for name, value in HTML_HEADERS.items():
        assert response.headers[name] == value


@pytest.mark.parametrize("path", ["/", "/exams/12345678901", "/j/12345678901", "/meetings/abc/user-1",
                                  "/workspace", "/u1/submission"])
def test_browser_routes_get_the_spa_shell(web_root: Path, path: str) -> None:
    _assert_html(_client(web_root).get(path), "<html>app shell</html>")


@pytest.mark.parametrize("path,body", [("/about", "<html>about</html>"), ("/about/", "<html>about</html>"),
                                       ("/guides/sql-playground", "<html>sql guide</html>")])
def test_content_pages(web_root: Path, path: str, body: str) -> None:
    _assert_html(_client(web_root).get(path), body)


def test_a_content_page_whose_file_is_missing_is_404(web_root: Path) -> None:
    response = _client(web_root).get("/faq")

    assert response.status_code == 404
    assert "Page not found" in response.text


def test_assets_are_immutable(web_root: Path) -> None:
    response = _client(web_root).get("/assets/branding/logo.png")

    assert response.status_code == 200
    assert response.content == b"\x89PNG fake"
    assert response.headers["content-type"] == "image/png"
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_scripts_and_styles_are_briefly_cached_with_correct_types(web_root: Path) -> None:
    client = _client(web_root)
    script = client.get("/js/app.js")
    style = client.get("/pages/site-pages.css")

    assert script.headers["content-type"].startswith("text/javascript")
    assert style.headers["content-type"].startswith("text/css")
    assert script.headers["cache-control"] == style.headers["cache-control"] == "public, max-age=300"


def test_robots_and_sitemap(web_root: Path) -> None:
    client = _client(web_root)

    assert client.get("/robots.txt").text == "User-agent: *"
    sitemap = client.get("/sitemap.xml")
    assert sitemap.headers["content-type"].startswith("application/xml")


def test_admin_console_routes(web_root: Path) -> None:
    client = _client(web_root)

    _assert_html(client.get("/admin"), "<html>admin shell</html>")
    _assert_html(client.get("/admin/users/u1"), "<html>admin shell</html>")
    assert client.get("/admin/console.js").text == "console.log('admin')"
    assert client.get("/admin/missing.js").status_code == 404


def test_unknown_api_paths_stay_json_404(web_root: Path) -> None:
    client = _client(web_root)
    for path in ("/api", "/api/v1/nope", "/api/v1/exams/123"):
        response = client.get(path)
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "NOT_FOUND"
    assert client.get("/api/v1/health").json()["status"] == "ok"


def test_api_routes_of_other_services_win_over_the_catch_all(web_root: Path) -> None:
    client = Harness(services=["admin", "web"], env={"WEB_ROOT": str(web_root)}).client

    response = client.get("/api/v1/admin/auth/session")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "ADMIN_AUTH_REQUIRED"


@pytest.mark.parametrize("path", ["/.env", "/assets/.hidden", "/%2e%2e/secret.txt", "/assets/%2e%2e/%2e%2e/secret.txt",
                                  "/..%2fsecret.txt", "/assets/..%5C..%5Csecret.txt", "/assets/missing.png",
                                  "/js/missing.js", "/assets/nothing-here"])
def test_hidden_missing_and_escaping_paths_are_404(web_root: Path, path: str) -> None:
    response = _client(web_root).get(path)

    assert response.status_code == 404
    assert "outside the root" not in response.text and "SECRET" not in response.text
    assert response.headers["x-frame-options"] == "SAMEORIGIN"


def test_missing_frontend_build_returns_a_503_page(tmp_path: Path) -> None:
    root = tmp_path / "empty"
    root.mkdir()
    client = _client(root)

    for path in ("/", "/exams/1", "/admin"):
        response = client.get(path)
        assert response.status_code == 503
        assert "has not been built" in response.text
        assert response.headers["cache-control"] == "no-store"
        assert response.headers["content-type"].startswith("text/html")


def test_head_requests_send_headers_only(web_root: Path) -> None:
    response = _client(web_root).head("/js/app.js")

    assert response.status_code == 200
    assert response.content == b""
    assert response.headers["content-length"] == str(len("export const app = 1;"))


def test_conditional_requests_get_304(web_root: Path) -> None:
    client = _client(web_root)
    etag = client.get("/assets/branding/logo.png").headers["etag"]

    response = client.get("/assets/branding/logo.png", headers={"If-None-Match": etag})
    assert response.status_code == 304
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"


def test_writes_are_not_served(web_root: Path) -> None:
    assert _client(web_root).post("/about").status_code == 405


def test_static_files_refuse_symlinks_that_escape_the_root(web_root: Path) -> None:
    link = web_root / "assets" / "escape.txt"
    try:
        os.symlink(web_root.parent / "secret.txt", link)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks are not permitted here")
    files = LocalStaticFiles(web_root)

    assert files.find(PurePosixPath("assets/escape.txt")) is None
    assert files.find(PurePosixPath("assets/branding/logo.png")) is not None


def test_the_repository_web_root_holds_the_copied_content() -> None:
    client = Harness(services=["web"]).client

    about = client.get("/about")
    assert about.status_code == 200
    assert 'href="/pages/site-pages.css"' in about.text
    assert client.get("/pages/site-pages.css").status_code == 200
    assert client.get("/assets/branding/codeleaf-emblem.png").status_code == 200
    assert "Disallow: /api/" in client.get("/robots.txt").text
    assert (REPO_ROOT / "web" / "sitemap.xml").is_file()
