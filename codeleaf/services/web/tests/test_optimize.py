"""The optimized site: fewer requests and long caching, with the same pages and behaviour."""

from __future__ import annotations

import fnmatch
import hashlib
import importlib.util
import json
import re
import shutil
import subprocess
from pathlib import Path, PurePosixPath

import pytest

from codeleaf.app.testing import Harness
from codeleaf.services.web.application.site import SiteCache
from codeleaf.services.web.config import DERIVED_DIR, REPO_ROOT
from codeleaf.services.web.domain.cdn import FUNCTION_DESTINATION, shell_file, static_rewrites, vercel_routing
from codeleaf.services.web.domain.optimize import IMAGE_VARIANTS, BundleError, SiteOptimizer
from codeleaf.services.web.domain.routes import APP_ROUTES, CONTENT_PAGES
from codeleaf.services.web.infrastructure.filesystem import LocalStaticFiles

IMMUTABLE = "public, max-age=31536000, immutable"

SHELL = """<html><head>
<link rel="icon" type="image/png" href="logo.png"/>
<meta property="og:image" content="https://example.test/logo.png"/>
<link rel="stylesheet" href="style.css"/>
</head><body>
<img src="assets/mark.png?v=one" alt=""/><img src="assets/mark.png?v=two" alt=""/>
<script src="https://cdn.example/lib.js"></script>
<script src="js/a.js"></script>
<script src="js/b.js"></script>
<div id="later">markup between scripts</div>
<script src="js/c.js"></script>
</body></html>"""


def _write(root: Path, relative: str, content: str | bytes) -> None:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode() if isinstance(content, str) else content)


@pytest.fixture
def web_root(tmp_path: Path) -> Path:
    root = tmp_path / "web"
    for relative, content in {
        "index.html": SHELL,
        "style.css": "body{background:url('assets/bg.png?v=old')}.mark{background:url(/assets/mark.png)}",
        "js/a.js": "var a = 1;",
        "js/b.js": "const b = a + 1; // no newline at the end",
        "js/c.js": "window.c = b;",
        "logo.png": b"\x89PNG logo",
        "assets/mark.png": b"\x89PNG mark",
        "assets/bg.png": b"\x89PNG bg",
        "admin.html": '<html><head><link rel="stylesheet" href="/admin.css"></head>'
                      '<body><script src="/admin.js"></script></body></html>',
        "admin.css": ".x{}",
        "admin.js": "console.log('admin')",
    }.items():
        _write(root, relative, content)
    return root


def _client(root: Path):
    return Harness(services=["web"], env={"WEB_ROOT": str(root)}).client


def _sha(body: bytes, length: int) -> str:
    return hashlib.sha256(body).hexdigest()[:length]


def _bundles(html: str) -> list[str]:
    return re.findall(r'<script src="(/_b/[^"]+)"></script>', html)


def test_back_to_back_scripts_become_one_bundle_in_order_and_markup_keeps_its_place(web_root: Path) -> None:
    client = _client(web_root)
    html = client.get("/").text

    bundles = _bundles(html)
    assert len(bundles) == 2  # a.js + b.js together; c.js after the markup on its own
    assert html.index(bundles[0]) < html.index('id="later"') < html.index(bundles[1])
    assert '<script src="https://cdn.example/lib.js"></script>' in html  # CDN scripts are left alone
    first = client.get(bundles[0])
    assert first.status_code == 200 and first.headers["cache-control"] == IMMUTABLE
    assert first.headers["content-type"].startswith("text/javascript")
    body = first.text
    assert body.index("var a = 1;") < body.index("const b = a + 1;")
    assert "// no newline at the end\n;" in body  # a trailing comment cannot swallow the next file
    assert client.get(bundles[1]).text.count("window.c = b;") == 1


def test_bundles_are_named_by_content_and_answer_304(web_root: Path) -> None:
    client = _client(web_root)
    url = _bundles(client.get("/").text)[0]
    response = client.get(url)

    assert re.fullmatch(r"/_b/app\.[0-9a-f]{12}\.js", url)
    assert url.split(".")[1] == _sha(response.content, 12)
    assert client.get(url, headers={"If-None-Match": response.headers["etag"]}).status_code == 304
    assert client.get("/_b/app.000000000000.js").status_code == 404


def test_one_image_gets_one_url_everywhere(web_root: Path) -> None:
    client = _client(web_root)
    html = client.get("/").text
    css_url = re.search(r'href="(/_b/style\.[0-9a-f]{12}\.css)"', html).group(1)
    css = client.get(css_url).text
    mark = f"/assets/mark.png?v={_sha(b'''\x89PNG mark''', 10)}"

    assert html.count(f'src="{mark}"') == 2  # ?v=one and ?v=two were two downloads of one image
    assert f"url({mark})" in css
    assert f"url('/assets/bg.png?v={_sha(b'''\x89PNG bg''', 10)}')" in css  # resolved from the stylesheet
    assert f'href="/logo.png?v={_sha(b"""\x89PNG logo""", 10)}"' in html
    assert 'content="https://example.test/logo.png"' in html  # social previews keep the full image


def test_every_screen_is_rendered_from_the_optimized_shell(web_root: Path) -> None:
    client = _client(web_root)
    for path in ("/workspace", "/u1/submission", "/meeting/123/u1", "/j/nonsense"):
        html = client.get(path).text
        assert "window.__CODELEAF_ROUTE" in html and len(_bundles(html)) == 2
        assert 'href="style.css"' not in html and 'src="js/' not in html  # nothing relative to the nested URL


def test_admin_page_files_are_fingerprinted(web_root: Path) -> None:
    client = _client(web_root)
    html = client.get("/admin").text
    script = _bundles(html)[0]
    style = re.search(r'href="(/_b/admin\.[0-9a-f]{12}\.css)"', html).group(1)

    assert re.fullmatch(r"/_b/admin\.[0-9a-f]{12}\.js", script)
    assert "console.log('admin')" in client.get(script).text and client.get(style).text == ".x{}"
    assert client.get("/admin.js").text == "console.log('admin')"  # the original URL still works


def test_editing_a_source_file_rebuilds_the_site(web_root: Path) -> None:
    client = _client(web_root)
    before = _bundles(client.get("/").text)[0]
    _write(web_root, "js/a.js", "var a = 2;")
    after = _bundles(client.get("/").text)[0]

    assert before != after and "var a = 2;" in client.get(after).text


def test_a_top_level_use_strict_is_never_bundled(web_root: Path) -> None:
    _write(web_root, "js/a.js", "'use strict';\nvar a = 1;")
    files = LocalStaticFiles(web_root)

    with pytest.raises(BundleError, match="use strict"):
        SiteOptimizer(lambda relative: (f := files.find(relative)) and f.read_bytes()).build([])


def test_large_images_shown_small_use_the_pre_scaled_copy(web_root: Path, tmp_path: Path) -> None:
    derived = tmp_path / "derived"
    _write(derived, "emblem-512.png", b"\x89PNG small")
    _write(web_root, "image.png", b"\x89PNG big")
    _write(web_root, "index.html", '<html><head><link rel="icon" href="image.png"/>'
                                   '<meta property="og:image" content="https://x.test/image.png"/></head>'
                                   '<body><img src="image.png"/></body></html>')
    site = SiteCache(LocalStaticFiles(web_root), derived).current()
    html = site.page(PurePosixPath("index.html"))
    small = f"/_b/emblem-512.{_sha(b'''\x89PNG small''', 12)}.png"

    assert html.count(small) == 2
    assert "https://x.test/image.png" in html
    assert site.asset(PurePosixPath(small.lstrip("/"))) == b"\x89PNG small"


# The repository's own web root -------------------------------------------------------------

def test_vercel_json_routing_matches_the_app_routes() -> None:
    config = json.loads((REPO_ROOT / "vercel.json").read_text(encoding="utf-8"))
    wanted = vercel_routing(path.name for path in (REPO_ROOT / "web").iterdir() if path.is_file())

    assert config["routes"] == wanted["routes"], "run: python scripts/build_web.py vercel"
    assert config["outputDirectory"] == "public"
    assert "rewrites" not in config and "headers" not in config  # a rewrite would hide the URL from the app
    assert config["routes"][-2:] == [{"handle": "filesystem"},
                                     {"src": "/(.*)", "dest": f"{FUNCTION_DESTINATION}?__codeleaf_path=$1"}]
    build = (REPO_ROOT / "scripts" / "vercel_build.sh").read_text(encoding="utf-8")
    assert config["buildCommand"] == "sh scripts/vercel_build.sh" and len(config["buildCommand"]) <= 256
    assert "set -e" in build and "scripts/build_web.py check" in build  # a stale public/ fails the deployment
    assert "scripts/precompile_runtimes.py" in build  # warm code runtimes, as before
    assert "framework" not in config  # the "python" preset bundles the function within the size limit


def test_the_pre_scaled_images_were_made_from_the_current_sources() -> None:
    sources = json.loads((DERIVED_DIR / "sources.json").read_text(encoding="utf-8"))
    for source, name in IMAGE_VARIANTS.items():
        raw = (REPO_ROOT / "web" / source).read_bytes()
        assert sources[name]["sha256"] == hashlib.sha256(raw).hexdigest(), "run: python scripts/build_web.py derive"
        assert (DERIVED_DIR / name).is_file()


@pytest.fixture(scope="module")
def built_site(tmp_path_factory: pytest.TempPathFactory) -> Path:
    spec = importlib.util.spec_from_file_location("build_web", REPO_ROOT / "scripts" / "build_web.py")
    build_web = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(build_web)
    out = tmp_path_factory.mktemp("public")
    build_web.build(out)
    return out


def test_the_static_build_serves_what_the_app_serves(built_site: Path) -> None:
    client = Harness(services=["web"]).client
    for key in APP_ROUTES:
        assert (built_site / shell_file(key)).read_bytes() == client.get(f"/{key}").content, key
    for url, page in CONTENT_PAGES.items():
        assert (built_site / page).read_bytes() == client.get(f"/{url}").content, url
    assert (built_site / "admin.html").read_bytes() == client.get("/admin").content


def test_every_file_a_built_page_names_exists_in_the_build(built_site: Path) -> None:
    pages = [built_site / "index.html", built_site / "admin.html", *(built_site / "site-pages").glob("*.html")]
    for page in pages:
        for url in re.findall(r'(?:src|href)="(/[^"/][^"?#]*)', page.read_text(encoding="utf-8")):
            target = built_site / url.lstrip("/")
            rewritten = any(rule["source"] == url for rule in static_rewrites())
            assert target.is_file() or rewritten or "." not in url.rsplit("/", 1)[-1], f"{page.name}: {url}"


def test_the_app_shell_needs_three_local_scripts_instead_of_twenty_one(built_site: Path) -> None:
    html = (built_site / "index.html").read_text(encoding="utf-8")
    local = re.findall(r'<script src="(/[^"]+)"', html)

    assert len(local) == 3 and all(src.startswith("/_b/") for src in local)
    assert 'src="js/' not in html


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_every_bundle_parses_as_one_classic_script(built_site: Path) -> None:
    check = ("const fs=require('fs'),vm=require('vm');"
             "for (const f of process.argv.slice(1)) new vm.Script(fs.readFileSync(f,'utf8'),{filename:f});")
    bundles = [str(path) for path in (built_site / "_b").glob("*.js")]
    result = subprocess.run(["node", "-e", check, *bundles], capture_output=True, text=True, timeout=60)

    assert result.returncode == 0, result.stderr


def test_the_function_renders_the_same_pages_without_the_files_left_out_of_its_bundle() -> None:
    """vercel.json leaves large web files out of the function (the CDN serves them). The pages the
    function renders (/j/<room>, meeting links...) must not change: image hashes come from the
    build's record (derived/versions.json) when the image itself is not there."""
    config = json.loads((REPO_ROOT / "vercel.json").read_text(encoding="utf-8"))
    globs = [g for g in config["functions"]["api/index.py"]["excludeFiles"].strip("{}").split(",")
             if g.startswith("web/")]
    globs.append("web/**/*.png")  # deleted in the Vercel build by: build_web.py prune
    assert "build_web.py prune" in (REPO_ROOT / "scripts" / "vercel_build.sh").read_text(encoding="utf-8")
    web = REPO_ROOT / "web"
    every = [path.relative_to(REPO_ROOT).as_posix() for path in web.rglob("*") if path.is_file()]
    left_out = {PurePosixPath(name).relative_to("web") for name in every
                if any(fnmatch.fnmatch(name, g) or fnmatch.fnmatch(name, g.replace("**/", "")) for g in globs)}
    assert PurePosixPath("assets/branding/codeleaf-home-background.png") in left_out
    assert not any(path.suffix in {".html", ".js", ".css"} for path in left_out)  # the function needs these
    files = LocalStaticFiles(web)

    def read(relative: PurePosixPath, hide: frozenset = frozenset()) -> bytes | None:
        found = None if relative in hide else files.find(relative)
        return found.read_bytes() if found else None

    def derived(name: str) -> bytes | None:
        path = DERIVED_DIR / name
        return path.read_bytes() if path.is_file() else None

    recorded = json.loads((DERIVED_DIR / "versions.json").read_text(encoding="utf-8"))
    pages = sorted(set(CONTENT_PAGES.values()))
    full = SiteOptimizer(read, derived).build(pages)
    deployed = SiteOptimizer(lambda r: read(r, frozenset(left_out)), derived, known_versions=recorded).build(pages)

    assert deployed.pages == full.pages and deployed.assets == full.assets
    assert dict(full.versions) == recorded, "run: python scripts/build_web.py build"


def test_line_endings_are_normalized_so_every_checkout_builds_the_same_site() -> None:
    from codeleaf.services.web.domain.optimize import normalized

    assert normalized(PurePosixPath("a.js"), b"x\r\ny") == b"x\ny"
    assert normalized(PurePosixPath("assets/LICENSE"), b"MIT\r\nok") == b"MIT\nok"  # no suffix: text
    assert normalized(PurePosixPath("blob"), b"\0\r\n") == b"\0\r\n"  # binary stays as is
    assert normalized(PurePosixPath("a.png"), b"\r\n") == b"\r\n"
