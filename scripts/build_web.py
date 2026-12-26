"""Build the browser app for the CDN (run by the Vercel build; stdlib only).

    python scripts/build_web.py build [--out public]   write the static site Vercel serves
    python scripts/build_web.py check                  fail if the committed public/ is out of date
    python scripts/build_web.py prune                  Vercel build only: drop web/ images from the function
    python scripts/build_web.py vercel [--check]       write (or check) vercel.json's routes
    python scripts/build_web.py derive                 regenerate the pre-scaled images (needs Pillow)

``build`` reads ``web/`` (never changing it) and writes ``--out``: every web-root
file, the optimized pages, the fingerprinted ``_b/`` files and one pre-rendered
shell per fixed app screen. See ``codeleaf/services/web/domain/optimize.py``
and ``cdn.py``.

``public/`` is committed: Vercel's Python preset serves a ``public/`` folder
from its CDN only when it is already in the uploaded files, before the build
command runs. Run ``build`` after changing ``web/``; the Vercel build runs
``check``, which fails the deployment (production stays as it was) when the
committed copy is out of date. Text is written with LF line endings on every
machine, so a Windows build and a Linux check agree byte for byte.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from codeleaf.services.web.application.site import VERSIONS_FILE, SiteCache  # noqa: E402
from codeleaf.services.web.config import DERIVED_DIR  # noqa: E402
from codeleaf.services.web.domain.cdn import shell_file, vercel_routing  # noqa: E402
from codeleaf.services.web.domain.optimize import APP_PAGE, IMAGE_VARIANTS, VARIANT_SIZE, normalized  # noqa: E402
from codeleaf.services.web.domain.routes import APP_ROUTES  # noqa: E402
from codeleaf.services.web.domain.shell import render_shell  # noqa: E402
from codeleaf.services.web.infrastructure.filesystem import LocalStaticFiles  # noqa: E402

WEB_ROOT = ROOT / "web"
VERCEL_JSON = ROOT / "vercel.json"
#: Records which source each derived image was made from, so a test can spot a stale one.
DERIVED_SOURCES = DERIVED_DIR / "sources.json"


def build(out: Path, versions: Path | None = None) -> None:
    """Write the site to ``out``, and the image hashes it used to ``versions`` (the derived folder's by default)."""
    site = SiteCache(LocalStaticFiles(WEB_ROOT), DERIVED_DIR).current()
    _write(versions or DERIVED_DIR / VERSIONS_FILE, _versions_json(site.versions))
    if out.exists():
        shutil.rmtree(out)
    for source in sorted(WEB_ROOT.rglob("*")):
        relative = source.relative_to(WEB_ROOT)
        if source.is_file() and not any(part.startswith(".") for part in relative.parts):
            _write(out / relative, normalized(PurePosixPath(relative.as_posix()), source.read_bytes()))
    written = 0
    for relative, html in site.pages.items():
        _write(out / relative, html.encode("utf-8"))
    for relative, body in site.assets.items():
        _write(out / relative, body)
        written += len(body)
    shell = site.page(APP_PAGE)
    if shell is None:
        raise SystemExit(f"[web] {WEB_ROOT / APP_PAGE} is missing")
    for key, route in APP_ROUTES.items():
        _write(out / shell_file(key), render_shell(shell, route).encode("utf-8"))
    print(f"[web] {len(site.pages)} pages, {len(site.assets)} fingerprinted files ({written // 1024} KB), "
          f"{len(APP_ROUTES)} shells -> {out}")


def check(committed: Path) -> int:
    """0 when ``committed`` holds exactly what ``build`` would write now."""
    with tempfile.TemporaryDirectory() as scratch:
        fresh = Path(scratch) / "public"
        build(fresh, versions=Path(scratch) / VERSIONS_FILE)
        wanted = _tree(fresh)
        wanted[f"<derived>/{VERSIONS_FILE}"] = (Path(scratch) / VERSIONS_FILE).read_bytes()
    current = _tree(committed) if committed.is_dir() else {}
    recorded = DERIVED_DIR / VERSIONS_FILE
    if recorded.is_file():
        current[f"<derived>/{VERSIONS_FILE}"] = recorded.read_bytes()
    stale = sorted(name for name in wanted.keys() | current.keys() if wanted.get(name) != current.get(name))
    if stale:
        print(f"[web] {committed} is out of date ({len(stale)} files, e.g. {', '.join(stale[:5])}): "
              "run python scripts/build_web.py build and commit public/")
        return 1
    print(f"[web] {committed} is up to date ({len(wanted)} files)")
    return 0


def prune() -> int:
    """Delete ``web/**/*.png`` inside Vercel's build container, before the function is bundled.

    The CDN serves every image from ``public/``, and the function only needs an image's hash,
    which it reads from ``derived/versions.json``. The Python preset bundles the whole project
    and ignores ``excludeFiles``, so deleting is the only way to keep them out (as
    ``precompile_runtimes.py`` does with the WebAssembly sources). Never runs outside Vercel.
    """
    if os.getenv("VERCEL") != "1":
        print("[web] prune: not a Vercel build, nothing removed")
        return 0
    removed = [path for path in WEB_ROOT.rglob("*.png") if path.is_file()]
    size = sum(path.stat().st_size for path in removed)
    for path in removed:
        path.unlink()
    print(f"[web] prune: left {len(removed)} images ({size // 1024} KB) out of the function; the CDN serves them")
    return 0


def _versions_json(versions) -> bytes:
    return (json.dumps(dict(versions), indent=2, sort_keys=True) + "\n").encode("utf-8")


def _tree(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in root.rglob("*") if path.is_file()}


def vercel(check: bool) -> int:
    config = json.loads(VERCEL_JSON.read_text(encoding="utf-8"))
    wanted = vercel_routing(path.name for path in WEB_ROOT.iterdir() if path.is_file())
    current = {key: config.get(key) for key in wanted}
    if check:
        if current != wanted:
            print("[web] vercel.json routing is out of date: run python scripts/build_web.py vercel")
            return 1
        print("[web] vercel.json routing is up to date")
        return 0
    for key in ("rewrites", "headers"):  # cannot be combined with routes
        config.pop(key, None)
    config.update(wanted)
    VERCEL_JSON.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    print(f"[web] wrote {len(wanted['routes'])} routes")
    return 0


def derive() -> None:
    from PIL import Image  # local tool only: the build and the app just read the result

    DERIVED_DIR.mkdir(parents=True, exist_ok=True)
    sources: dict[str, dict[str, str]] = {}
    for source, name in sorted(IMAGE_VARIANTS.items()):
        raw = (WEB_ROOT / source).read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        if name in sources:
            if sources[name]["sha256"] != digest:
                raise SystemExit(f"[web] {name} is derived from two different images")
            continue
        image = Image.open(io.BytesIO(raw))
        image.thumbnail((VARIANT_SIZE, VARIANT_SIZE), Image.Resampling.LANCZOS)
        buffer = io.BytesIO()
        image.save(buffer, "PNG", optimize=True)
        (DERIVED_DIR / name).write_bytes(buffer.getvalue())
        sources[name] = {"source": source, "sha256": digest, "size": f"{image.width}x{image.height}"}
        print(f"[web] {name}: {image.width}x{image.height}, {len(buffer.getvalue()) // 1024} KB "
              f"(from {source}, {len(raw) // 1024} KB)")
    DERIVED_SOURCES.write_text(json.dumps(sources, indent=2) + "\n", encoding="utf-8")


def _write(path: Path, body: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    build_cmd = commands.add_parser("build")
    build_cmd.add_argument("--out", type=Path, default=ROOT / "public")
    vercel_cmd = commands.add_parser("vercel")
    vercel_cmd.add_argument("--check", action="store_true")
    commands.add_parser("check")
    commands.add_parser("prune")
    commands.add_parser("derive")
    args = parser.parse_args()
    if args.command == "build":
        build(args.out.resolve())
        return 0
    if args.command == "check":
        return check(ROOT / "public")
    if args.command == "prune":
        return prune()
    if args.command == "vercel":
        return vercel(args.check)
    derive()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
