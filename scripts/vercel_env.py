"""Keep the backend projects' environment variables equal to the original project's (stdlib only).

    python scripts/vercel_env.py missing            the production variables each backend still lacks
    python scripts/vercel_env.py set [NAME ...]     ask once for each value (hidden) and store it on every
                                                    backend; no NAME: every missing one
    python scripts/vercel_env.py set --rotate NAME  the same, also on the original project (a rotated secret)

Every backend runs the whole app (codeleaf/app/topology.py), so each needs the
production variables the single deployment had. Vercel never reveals a
Sensitive variable, not even to its owner, so those cannot be copied between
projects: this asks for each value once and writes it to every project, with
the type it has on the original project. Values go from the prompt to the
Vercel CLI's standard input only: never to the screen, a file or a command
line. Needs the Vercel CLI, logged in to the team that owns the projects.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from codeleaf.app.topology import BACKENDS, WEB  # noqa: E402

#: Set by Vercel itself on every deployment; never copied.
SYSTEM_PREFIXES = ("VERCEL", "TURBO_", "NX_")
TARGET = "production"


def _vercel(*args: str, stdin: str | None = None) -> str:
    executable = shutil.which("vercel")
    if executable is None:
        raise SystemExit("The Vercel CLI is not installed (npm i -g vercel).")
    result = subprocess.run([executable, *args], input=stdin, capture_output=True, text=True,
                            env={**os.environ, "MSYS_NO_PATHCONV": "1"})
    return result.stdout


def _variables(project: str) -> dict[str, str]:
    """Production variable name -> type (sensitive, encrypted, plain)."""
    output = _vercel("api", f"/v10/projects/{project}/env")
    try:
        envs = json.loads(output[output.index("{"):])["envs"]
    except (ValueError, KeyError) as error:
        raise SystemExit(f"Could not list the variables of {project}: is the CLI logged in?") from error
    return {env["key"]: env["type"] for env in envs
            if TARGET in (env.get("target") or []) and not env["key"].startswith(SYSTEM_PREFIXES)}


def missing() -> int:
    wanted = _variables(WEB.vercel_name)
    for project in BACKENDS:
        lacking = sorted(set(wanted) - set(_variables(project.vercel_name)))
        print(f"{project.vercel_name}: {', '.join(lacking) if lacking else 'complete'}")
    return 0


def set_values(names: list[str], *, rotate: bool) -> int:
    wanted = _variables(WEB.vercel_name)
    if not names:
        have = [_variables(project.vercel_name) for project in BACKENDS]
        names = sorted(name for name in wanted if any(name not in variables for variables in have))
    projects = [project.vercel_name for project in BACKENDS] + ([WEB.vercel_name] if rotate else [])
    if not names:
        print("Every backend already has every production variable.")
        return 0
    print(f"Values are stored on {', '.join(projects)}. Press Enter to skip one.")
    failed = 0
    for name in names:
        value = getpass.getpass(f"{name}: ")
        if not value:
            print(f"  skipped {name}")
            continue
        body = json.dumps({"key": name, "value": value, "type": wanted.get(name, "sensitive"),
                           "target": [TARGET]})
        for project in projects:
            reply = _vercel("api", f"/v10/projects/{project}/env?upsert=true", "-X", "POST", "--input", "-",
                            stdin=body)
            if '"created"' not in reply:
                failed += 1
                print(f"  {name}: not stored on {project}")
        print(f"  stored {name}")
    print("Redeploy the projects for the values to take effect." if not failed else f"{failed} writes failed.")
    return 1 if failed else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("missing")
    set_cmd = commands.add_parser("set")
    set_cmd.add_argument("names", nargs="*")
    set_cmd.add_argument("--rotate", action="store_true", help="also update the original project")
    args = parser.parse_args()
    if args.command == "missing":
        return missing()
    return set_values(args.names, rotate=args.rotate)


if __name__ == "__main__":
    raise SystemExit(main())
