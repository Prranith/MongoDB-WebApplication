"""How the platform is split across Vercel projects, and which project serves each path.

One web project and four backend projects (HLD: ``docs/architecture.md``,
"Deployment topology"):

* **codeleaf** (web) serves the static site from Vercel's CDN and runs no
  function. Its ``vercel.json`` rewrites every other path to a backend.
* **codeleaf-core**: accounts and sessions, the admin console, analytics,
  room numbers and the pages whose HTML depends on the URL (``/j/<room>``…).
* **codeleaf-exam**: exam rooms, proctoring, exam media and exam emails,
  including the grading and the code runs of an exam.
* **codeleaf-engine**: the code runner, the Mongo/SQL playgrounds, the
  datasets and the job queue's own endpoints.
* **codeleaf-collab**: meetings and the AI editor assistant.

Every backend runs the *same* app with every service (``create_app``), not a
slice of it. All state is in the shared MongoDB, so in-process contracts,
domain events, job handlers, room directories and the rate-limit catalogue
stay complete in each project, and no request ever calls another project.
The split partitions traffic: each project scales, cold-starts and fails on
its own, and only the projects that run code ship the code runtimes.

A rewrite between projects of one Vercel account is internal: the backend
receives the visitor's IP (``x-forwarded-for``), the web host
(``x-forwarded-host``), the cookies and the query string unchanged, responses
stream, and public cache headers are honoured by the web project's edge. So
sessions, rate limits, the origin guard and the edge cache work as on one domain.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from codeleaf.services.web.domain.cdn import FUNCTION_DESTINATION, ORIGINAL_PATH_PARAM, vercel_routing

SCHEMA_URL = "https://openapi.vercel.sh/vercel.json"
#: Where the per-project configuration lives in the repository (each project's Root Directory).
DEPLOY_DIR = "deploy"
#: The Python the backends run (Vercel's current default, pinned so a platform default change is deliberate).
PYTHON_VERSION = "3.12"
#: How long one request may run in a backend (NDJSON runs and queue waits need up to ~40 s).
MAX_DURATION = 60
#: Where the backends' functions run: Mumbai, next to the MongoDB Atlas clusters (AWS ap-south-1) and the
#: students. A request makes several database round trips (and a cold start dozens), so this keeps each one
#: at a few milliseconds instead of ~200 ms across the world.
REGION = "bom1"


@dataclass(frozen=True)
class Project:
    key: str
    vercel_name: str
    #: Ships the code runtimes and runs queued jobs (code runs, grading). The others never claim a job.
    runs_code: bool = False

    @property
    def origin(self) -> str:
        return f"https://{self.vercel_name}.vercel.app"

    @property
    def root(self) -> str:
        return f"{DEPLOY_DIR}/{self.key}"


WEB = Project("web", "codeleaf")
CORE = Project("core", "codeleaf-core")
EXAM = Project("exam", "codeleaf-exam", runs_code=True)
ENGINE = Project("engine", "codeleaf-engine", runs_code=True)
COLLAB = Project("collab", "codeleaf-collab")
BACKENDS = (CORE, EXAM, ENGINE, COLLAB)
PROJECTS = (WEB, *BACKENDS)
#: Every path no rule below names: auth, users, colleges, room numbers, analytics, the admin console,
#: health, the dynamic pages and the app's own 404s.
FALLBACK = CORE

#: Path pattern -> owner, first match wins. Patterns match the whole path (no query string).
ROUTES: tuple[tuple[str, Project], ...] = (
    # Original (classic) API of the browser app.
    (r"/api/exam(?:/.*)?", EXAM),
    (r"/api/jobs/[^/]*~[^/]*", EXAM),  # exam job ids carry a ~tag (classic_api exam_shapes.tag_job)
    (r"/api/jobs(?:/.*)?", ENGINE),
    (r"/api/(?:sandbox|sql|sample)(?:/.*)?", ENGINE),
    (r"/api/(?:query|snippets|collections|schema)(?:/.*)?", ENGINE),
    (r"/api/(?:meeting|ai)(?:/.*)?", COLLAB),
    # Admin console pages that need the code runtimes: draining runs queued jobs, and the
    # services page reports the runtimes the runner has.
    (r"/api/(?:v1/)?admin/queue/drain", ENGINE),
    (r"/api/(?:v1/)?admin/services", ENGINE),
    # The versioned API (QStash's exam timer and emailed archive links included).
    (r"/api/v1/(?:exams|proctoring|media|notifications|webhooks)(?:/.*)?", EXAM),
    (r"/api/v1/(?:executions|jobs|mongo|sql|datasets)(?:/.*)?", ENGINE),
    (r"/api/v1/(?:meetings|assistant)(?:/.*)?", COLLAB),
)

_COMPILED = tuple((re.compile(pattern), project) for pattern, project in ROUTES)


def project_for(path: str) -> Project:
    """The backend that serves ``path`` behind the web project."""
    for pattern, project in _COMPILED:
        if pattern.fullmatch(path):
            return project
    return FALLBACK


def web_routing(root_files: Iterable[str]) -> dict[str, Any]:
    """The web project's ``routes``: the static site as in :func:`vercel_routing`, then each API
    path to its backend and every remaining path to :data:`FALLBACK`."""
    tail = [{"src": f"^({pattern})$", "dest": f"{project.origin}$1"} for pattern, project in ROUTES]
    tail.append({"src": "^(/.*)$", "dest": f"{FALLBACK.origin}$1"})
    return vercel_routing(root_files, tail=tail)


def backend_routing() -> dict[str, Any]:
    """A backend's ``routes``: every request to the function (the web project serves the static site)."""
    return {"routes": [{"src": "/(.*)", "dest": f"{FUNCTION_DESTINATION}?{ORIGINAL_PATH_PARAM}=$1"}]}


def backend_environment(project: Project) -> dict[str, str]:
    """Defaults the project's entry file sets (the Vercel project's own variables still win)."""
    # No runtime is prepared at start: most cold starts never run code, and preparing Python, Clang and a JVM
    # costs several seconds of CPU. A language is prepared when it is about to be used (the first run, the first
    # edit of a program in the workspace, the start of an exam that needs it).
    env = {"CODELEAF_PROJECT": project.key, "CODELEAF_PREWARM": "0"}
    if not project.runs_code:
        env["CODELEAF_RUN_JOBS"] = "0"
    return env


#: Requirements only the code runner imports (lazily); projects that never run code leave them out.
CODE_RUNTIME_PACKAGES = ("wasmtime", "quickjs", "backports.zstd")
#: Compares with the commit of the project's last successful deployment (Vercel sets it), so a push of several
#: commits or a retry after a failed build is judged on everything since then. A commit missing from the
#: clone makes git fail, and any status but 0 builds. A redeploy of the commit already deployed (to pick up
#: changed environment variables) has nothing to compare, so it always builds.
_SHARED_DIFF = ('[ "$VERCEL_GIT_PREVIOUS_SHA" != "$VERCEL_GIT_COMMIT_SHA" ] && '
                'git diff --quiet "${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}" HEAD --')


def ignore_command(project: Project) -> str:
    """Vercel's "Ignored Build Step": exit 0 (skip the build) when a push changed nothing this project ships."""
    if project is WEB:
        paths = ["public", "web", "scripts/build_web.py", "scripts/deploy_layout.py", "codeleaf/services/web",
                 "codeleaf/app/topology.py", WEB.root]
        return " ".join([_SHARED_DIFF, *(f"':(top){path}'" for path in paths)])
    unshipped = ["public", "docs", "*.md", WEB.root, *(other.root for other in BACKENDS if other is not project)]
    if project is not CORE:
        unshipped.append("web")  # only core renders pages
    if not project.runs_code:
        unshipped += ["runtimes", "scripts/precompile_runtimes.py"]
    return " ".join([_SHARED_DIFF, "':(top)'", *(f"':(top,exclude){path}'" for path in unshipped)])


def deployment_files(root_files: Iterable[str], requirements: str) -> dict[str, str]:
    """Every generated file under ``deploy/``, by repository path (``scripts/deploy_layout.py``)."""
    files = {f"{WEB.root}/vercel.json": _json({
        "$schema": SCHEMA_URL,
        "framework": None,
        "installCommand": "",
        "buildCommand": "sh build.sh",
        "outputDirectory": "public",
        "ignoreCommand": "sh ignore.sh",
        **web_routing(root_files),
    }), f"{WEB.root}/build.sh": _WEB_BUILD, f"{WEB.root}/ignore.sh": _ignore_script(WEB)}
    for project in BACKENDS:
        includes = "{codeleaf/**,web/**,runtimes/**}" if project.runs_code else "{codeleaf/**,web/**}"
        files[f"{project.root}/vercel.json"] = _json({
            "$schema": SCHEMA_URL,
            "buildCommand": f"python3 ../../scripts/deploy_layout.py stage {project.key}",
            "ignoreCommand": "sh ignore.sh",
            "regions": [REGION],
            "functions": {"api/index.py": {"includeFiles": includes, "maxDuration": MAX_DURATION}},
            **backend_routing(),
        })
        files[f"{project.root}/api/index.py"] = _entry(project)
        files[f"{project.root}/ignore.sh"] = _ignore_script(project)
        files[f"{project.root}/.python-version"] = f"{PYTHON_VERSION}\n"
        files[f"{project.root}/requirements.txt"] = _requirements(project, requirements)
    return files


def _ignore_script(project: Project) -> str:
    return ("# Vercel's Ignored Build Step for " + project.vercel_name + " (generated by scripts/deploy_layout.py;\n"
            "# do not edit). Exit 0 skips the build when the push changed nothing this project ships; any\n"
            "# other status (a change, no previous commit to compare with, or a redeploy) builds.\n"
            + ignore_command(project) + "\n")


def _json(value: dict[str, Any]) -> str:
    return json.dumps(value, indent=2) + "\n"


def _requirements(project: Project, requirements: str) -> str:
    header = f"# Generated by scripts/deploy_layout.py from requirements.txt for {project.vercel_name}; do not edit.\n"
    lines = requirements.splitlines()
    if not project.runs_code:
        lines = [line for line in lines
                 if re.split(r"[<>=\[ ]", line.strip(), maxsplit=1)[0] not in CODE_RUNTIME_PACKAGES]
    return header + "\n".join(lines) + "\n"


def _entry(project: Project) -> str:
    defaults = "".join(f'os.environ.setdefault("{name}", "{value}")\n'
                       for name, value in backend_environment(project).items())
    return f'''"""Vercel entry point of {project.vercel_name} (generated by scripts/deploy_layout.py; do not edit).

The same app as every CodeLeaf backend; codeleaf/app/topology.py says which paths
the web project sends here. The build copies codeleaf/ (and what else this
project ships) next to this folder.
"""

import os
import sys
from pathlib import Path

{defaults}sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from codeleaf.app import create_app  # noqa: E402
from codeleaf.app.vercel import OriginalPathMiddleware  # noqa: E402

app = OriginalPathMiddleware(create_app())
'''


_WEB_BUILD = """# Build of the web project (generated by scripts/deploy_layout.py; do not edit).
# Fails (production stays as it was) when the committed public/ is out of date, then
# publishes it as this project's static output.
set -e
PY=$(command -v python3.12 || command -v python3 || command -v python)
cd ../..
"$PY" scripts/deploy_layout.py stage web
"""
