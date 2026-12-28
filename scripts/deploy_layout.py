"""The per-project layout of the split Vercel deployment (stdlib only).

    python scripts/deploy_layout.py write           regenerate deploy/*/ from codeleaf/app/topology.py
    python scripts/deploy_layout.py check           fail if the committed deploy/*/ files are out of date
    python scripts/deploy_layout.py stage <project> Vercel build step of one project (web, core, exam, engine, collab)

Each Vercel project's Root Directory is ``deploy/<project>``. Vercel's Python
preset bundles what is in that folder, so a backend's build (``stage``) copies
in the code it ships: ``codeleaf/`` without tests, ``web/`` without the images
the CDN serves and, for the projects that run code, ``runtimes/`` after
``precompile_runtimes.py`` has prepared them. The web project's build checks
that the committed ``public/`` is current and publishes it. Copies are
git-ignored and never edited by hand.
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

WEB_ROOT = ROOT / "web"
#: The project keys of codeleaf/app/topology.py (a test keeps them equal), for the command line.
PROJECT_KEYS = ("web", "core", "exam", "engine", "collab")
#: Never part of a function bundle.
_SKIP_DIRS = {"tests", "__pycache__", ".pytest_cache", "teavm"}
_SKIP_SUFFIXES = {".pyc", ".pyo"}


def _topology():
    """codeleaf/app/topology.py, loaded on its own: importing it as ``codeleaf.app.topology`` would run
    ``codeleaf/app/__init__.py``, which needs the app's packages, and a build has only the standard library."""
    spec = importlib.util.spec_from_file_location("codeleaf_topology", ROOT / "codeleaf" / "app" / "topology.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses resolve the module by name
    spec.loader.exec_module(module)
    return module


def expected() -> dict[str, str]:
    deployment_files = _topology().deployment_files
    requirements = (ROOT / "requirements.txt").read_text(encoding="utf-8")
    return deployment_files((path.name for path in WEB_ROOT.iterdir() if path.is_file()), requirements)


def write() -> int:
    for relative, text in expected().items():
        target = ROOT / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(text.encode("utf-8"))
    print(f"[deploy] wrote {len(expected())} files under deploy/")
    return 0


def check() -> int:
    stale = [relative for relative, text in expected().items()
             if not (ROOT / relative).is_file() or (ROOT / relative).read_bytes() != text.encode("utf-8")]
    if stale:
        print(f"[deploy] out of date: {', '.join(stale)}: run python scripts/deploy_layout.py write")
        return 1
    print("[deploy] deploy/ is up to date")
    return 0


def stage_web() -> int:
    if subprocess.run([sys.executable, str(ROOT / "scripts" / "build_web.py"), "check"]).returncode:
        return 1
    target = ROOT / "deploy" / "web" / "public"
    _replace(ROOT / "public", target)
    print(f"[deploy] web: published public/ as {target}")
    return 0


def stage(key: str) -> int:
    if key == "web":
        return stage_web()
    project = next(project for project in _topology().PROJECTS if project.key == key)
    target = ROOT / project.root
    if project.runs_code and os.getenv("CODELEAF_PRECOMPILE", "1") != "0":
        if subprocess.run([sys.executable, str(ROOT / "scripts" / "precompile_runtimes.py")]).returncode:
            print("[deploy] precompile failed; runtimes are prepared at first use")
    _replace(ROOT / "codeleaf", target / "codeleaf")
    _replace(WEB_ROOT, target / "web", skip_suffixes={".png"}, skip_names={"README.md"})
    if project.runs_code:
        _replace(ROOT / "runtimes", target / "runtimes", skip_names={"README.md"})
    shipped = sum(path.stat().st_size for path in target.rglob("*") if path.is_file())
    print(f"[deploy] {project.vercel_name}: staged {shipped // (1024 * 1024)} MB in {target}")
    return 0


def _replace(source: Path, target: Path, *, skip_suffixes: set[str] = frozenset(),
             skip_names: set[str] = frozenset()) -> None:
    if target.exists():
        shutil.rmtree(target)

    def ignored(folder: str, names: list[str]) -> set[str]:
        return {name for name in names
                if name in _SKIP_DIRS or name in skip_names
                or Path(name).suffix in _SKIP_SUFFIXES | set(skip_suffixes)}

    shutil.copytree(source, target, ignore=ignored)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("write")
    commands.add_parser("check")
    stage_cmd = commands.add_parser("stage")
    stage_cmd.add_argument("project", choices=PROJECT_KEYS)
    args = parser.parse_args()
    if args.command == "write":
        return write()
    if args.command == "check":
        return check()
    return stage(args.project)


if __name__ == "__main__":
    raise SystemExit(main())
