from __future__ import annotations

import os
import re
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


SHELL = "<html><head><title>app</title></head><body>app shell</body></html>"


@pytest.fixture
def web_root(tmp_path: Path) -> Path:
    root = tmp_path / "web"
    files = {
        "index.html": SHELL,
        "admin.html": "<html>admin console</html>",
        "admin.js": "console.log('admin')",
        "admin/core.js": "console.log('core')",
        "assets/branding/logo.png": b"\x89PNG fake",
        "assets/.hidden": "hidden",
        "js/app.js": "export const app = 1;",
        "style.css": "body{}",
        "site-pages/about.html": "<html>about</html>",
        "site-pages/guides-sql-playground.html": "<html>sql guide</html>",
        "site-pages/site-pages.css": "body{}",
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


def _route_script(name: str, initial: str, content: str | None = None) -> str:
    data = f'{{"name":"{name}","initial":"{initial}"' + (f',"content":"{content}"' if content else "") + "}"
    return f"<script>window.__CODELEAF_ROUTE = {data};</script>"


@pytest.mark.parametrize("path,name,initial", [
    ("/", "home", "home"), ("/home", "home", "home"), ("/workspace", "workspace", "workspace"),
    ("/workspaceide", "workspace", "workspace"), ("/dbexplorer", "dbexplorer", "db"),
    ("/examportal", "examportal", "examportal"), ("/createExam", "create-exam", "create-exam"),
    ("/liveLeaderBoard", "leaderboard", "leaderboard"), ("/joinmeet", "join-meeting", "join-meeting"),
    ("/u1/submission", "exam-paper", "exam-paper"),
])
def test_app_screens_get_the_shell_with_their_route(web_root: Path, path: str, name: str, initial: str) -> None:
    expected = SHELL.replace("</head>", _route_script(name, initial) + "</head>")
    _assert_html(_client(web_root).get(path), expected)


def test_workspace_content_alias_is_not_indexed_and_points_at_the_public_page(web_root: Path) -> None:
    shell = ('<html><head><meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, '
             'max-video-preview:-1"/><link rel="canonical" href="https://codeleaf-org.vercel.app/"/></head></html>')
    _write(web_root, "index.html", shell)
    response = _client(web_root).get("/workspaceide/faq")

    assert '<meta name="robots" content="noindex,follow"/>' in response.text
    assert '<link rel="canonical" href="https://codeleaf-org.vercel.app/faq"/>' in response.text
    assert _route_script("workspace-content", "workspace", "/faq") in response.text
    assert _client(web_root).get("/workspaceide/nope").status_code == 404


def test_meeting_links_preselect_the_room(web_root: Path) -> None:
    text = _client(web_root).get("/meeting/12345678901/user-1").text

    assert _route_script("join-meeting", "join-meeting") in text
    assert '<script>window.__CODELEAF_MEETING_ROOM = {"meetingId":"12345678901","userId":"user-1"};</script>' in text


def test_invite_links_for_unknown_rooms_open_home(web_root: Path) -> None:
    client = _client(web_root)

    text = client.get("/j/123-4567-8901").text
    assert _route_script("home", "home") in text
    assert '"roomId":"12345678901","kind":"","display":"123 4567 8901"' in text
    assert '"roomId":"","kind":"","display":""' in client.get("/j/nonsense").text


def test_unknown_browser_paths_get_the_plain_shell(web_root: Path) -> None:
    _assert_html(_client(web_root).get("/some/client/route"), SHELL)


def test_favicon_is_empty(web_root: Path) -> None:
    assert _client(web_root).get("/favicon.ico").status_code == 204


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
    style = client.get("/style.css")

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

    _assert_html(client.get("/admin"), "<html>admin console</html>")
    assert client.get("/admin.js").text == "console.log('admin')"
    assert client.get("/admin/admin.js").text == "console.log('admin')"
    assert client.get("/admin/core.js").text == "console.log('core')"
    assert client.get("/admin/missing.js").status_code == 404
    assert client.get("/admin/api/x").status_code == 404


def test_unknown_api_paths_stay_json_404(web_root: Path) -> None:
    client = _client(web_root)
    for path in ("/api/v1/nope", "/api/v1/exams/123"):
        response = client.get(path)
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "NOT_FOUND"
    for path in ("/api", "/api/nope"):  # the classic API answers in its own flat shape
        response = client.get(path)
        assert response.status_code == 404
        assert response.json()["code"] == "NOT_FOUND" and isinstance(response.json()["error"], str)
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
    stylesheet = re.search(r'href="(/_b/site-pages\.[0-9a-f]{12}\.css)"', about.text)
    assert stylesheet and client.get(stylesheet.group(1)).status_code == 200
    assert client.get("/site-pages/site-pages.css").status_code == 200  # the original URL still works
    assert "window.__CODELEAF_ROUTE" in client.get("/examportal").text
    assert client.get("/style.css").status_code == client.get("/admin").status_code == 200
    assert client.get("/assets/branding/codeleaf-emblem.png").status_code == 200
    assert "Disallow: /api/" in client.get("/robots.txt").text
    assert (REPO_ROOT / "web" / "sitemap.xml").is_file()


@pytest.mark.parametrize("path, expected", [
    ("/j/style.css", "body{}"),                       # from /j/<roomId>
    ("/meeting/123/js/app.js", "export const app = 1;"),  # from /meeting/<id>/<user>
    ("/s1/assets/branding/logo.png", None),           # from /<student>/submission
])
def test_nested_screens_get_the_shells_relative_files(web_root: Path, path: str, expected: str | None) -> None:
    response = _client(web_root).get(path)
    assert response.status_code == 200
    if expected is not None:
        assert response.text == expected


def test_nested_lookup_only_reaches_the_shells_own_files(web_root: Path) -> None:
    client = _client(web_root)
    assert client.get("/a/b/c/style.css").status_code == 404
    assert client.get("/x/robots.txt").status_code == 404
    assert client.get("/x/missing.css").status_code == 404
