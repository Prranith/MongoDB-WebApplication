"""The split deployment: every route reaches the project that owns its service, and deploy/ is current."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fastapi.routing import APIRoute

from codeleaf.app.testing import Harness, all_routes
from codeleaf.app.topology import (
    BACKENDS, COLLAB, CORE, ENGINE, EXAM, FALLBACK, ROUTES, WEB, backend_environment, deployment_files,
    project_for,
)

REPO_ROOT = Path(__file__).resolve().parents[3]

#: Which project owns each service's versioned routes (the HLD's service-to-project table).
OWNER = {
    "exam": EXAM, "proctoring": EXAM, "media": EXAM, "notification": EXAM,
    "execution": ENGINE, "jobs": ENGINE, "mongo_playground": ENGINE, "sql_playground": ENGINE, "datasets": ENGINE,
    "meeting": COLLAB, "assistant": COLLAB,
    "identity": CORE, "room_registry": CORE, "analytics": CORE, "admin": CORE, "web": CORE,
    "platform_controls": CORE,
}
#: The original API's route groups (codeleaf/services/classic_api/routes/<group>.py).
CLASSIC_OWNER = {"exam_rooms": EXAM, "exam_participants": EXAM, "workspace": ENGINE, "playground": ENGINE,
                 "meeting": COLLAB, "assistant": COLLAB, "auth_misc": CORE, "admin": CORE,
                 "admin_control": CORE, "platform": CORE}
#: Routes served elsewhere than their group: they need what another project has.
EXCEPTIONS = {
    "/api/admin/queue/drain": ENGINE, "/api/v1/admin/queue/drain": ENGINE,  # runs queued code jobs
    "/api/admin/services": ENGINE, "/api/v1/admin/services": ENGINE,  # reports the code runtimes
}


def _sample(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "x1", path)


def _owner(route: APIRoute) -> object:
    module = route.endpoint.__module__.split(".")
    if module[:3] == ["codeleaf", "services", "classic_api"]:
        return CLASSIC_OWNER[module[-1]]
    if module[:2] == ["codeleaf", "services"]:
        return OWNER[module[2]]
    return CORE  # the platform's own (health, docs)


@pytest.fixture(scope="module")
def routes() -> list[APIRoute]:
    app = Harness(services=None).app  # every service, as each backend runs
    return [route for route in all_routes(app) if isinstance(route, APIRoute)]


def test_every_route_reaches_the_project_that_owns_its_service(routes: list[APIRoute]) -> None:
    wrong = []
    for route in routes:
        path = _sample(route.path)
        wanted = EXCEPTIONS.get(route.path, _owner(route))
        if route.path == "/{full_path:path}":  # the web fallback: any other path
            path = "/some/page"
        if project_for(path) is not wanted:
            wrong.append(f"{route.path} -> {project_for(path).key}, wanted {wanted.key}")
    assert not wrong
    assert len(routes) > 150


def test_job_polls_reach_a_project_that_runs_the_job() -> None:
    assert project_for("/api/jobs/job_abc~submit-coding") is EXAM
    assert project_for("/api/jobs/job_abc") is ENGINE
    assert project_for("/api/exam/room/123/grading/job_abc~submit") is EXAM
    for path in ("/api/jobs/x", "/api/jobs/x~run-one", "/api/v1/jobs/x", "/api/v1/jobs/drain",
                 "/api/exam/grading/drain", "/api/sandbox/run", "/api/v1/executions",
                 "/api/admin/queue/drain", "/api/v1/exams/1/submissions"):
        assert project_for(path).runs_code, path


def test_paths_reached_from_outside_the_app() -> None:
    assert project_for("/api/v1/webhooks/exam-timer") is EXAM  # QStash
    assert project_for("/api/exam/timer") is EXAM
    assert project_for("/api/v1/exams/123/archive/download") is EXAM  # emailed link
    assert project_for("/reset-password") is CORE  # emailed link
    for page in ("/j/12345678901", "/meeting/1/2", "/alice/submission", "/favicon.ico", "/api/v1/health",
                 "/api/nope", "/api/v1/nope"):
        assert project_for(page) is FALLBACK


def test_only_the_projects_that_run_code_run_jobs() -> None:
    assert {project.key for project in BACKENDS if project.runs_code} == {"exam", "engine"}
    assert backend_environment(CORE) == {"CODELEAF_PROJECT": "core", "CODELEAF_RUN_JOBS": "0",
                                         "CODELEAF_PREWARM": "0"}
    # No backend prepares a language runtime at start: most cold starts never run code.
    assert backend_environment(ENGINE) == {"CODELEAF_PROJECT": "engine", "CODELEAF_PREWARM": "0"}


def test_patterns_are_anchored_whole_path_patterns() -> None:
    for pattern, _ in ROUTES:
        assert pattern.startswith("/") and not pattern.startswith("^") and not pattern.endswith("$")
        re.compile(pattern)


def _files() -> dict[str, str]:
    requirements = (REPO_ROOT / "requirements.txt").read_text(encoding="utf-8")
    return deployment_files((path.name for path in (REPO_ROOT / "web").iterdir() if path.is_file()), requirements)


def test_the_committed_deploy_folder_is_current() -> None:
    stale = [relative for relative, text in _files().items()
             if not (REPO_ROOT / relative).is_file()
             or (REPO_ROOT / relative).read_bytes() != text.encode("utf-8")]
    assert not stale, "run: python scripts/deploy_layout.py write"


def test_the_web_project_runs_no_function_and_routes_the_rest_to_the_backends() -> None:
    config = json.loads(_files()[f"{WEB.root}/vercel.json"])
    routes = config["routes"]
    tail = routes[routes.index({"handle": "filesystem"}) + 1:]

    assert config["framework"] is None and config["outputDirectory"] == "public"
    assert all(route["dest"].startswith("https://codeleaf-") for route in tail)
    assert tail[-1] == {"src": "^(/.*)$", "dest": "https://codeleaf-core.vercel.app$1"}
    assert len(tail) == len(ROUTES) + 1
    assert len(routes) <= 2048  # Vercel's limit per deployment
    for command in ("buildCommand", "ignoreCommand"):
        assert len(config[command]) <= 256


def test_backends_ship_what_they_need() -> None:
    files = _files()
    for project in BACKENDS:
        config = json.loads(files[f"{project.root}/vercel.json"])
        function = config["functions"]["api/index.py"]
        assert ("runtimes/**" in function["includeFiles"]) == project.runs_code
        assert config["routes"] == [{"src": "/(.*)", "dest": "/api/index.py?__codeleaf_path=$1"}]
        assert f'"CODELEAF_PROJECT", "{project.key}"' in files[f"{project.root}/api/index.py"]
        requirements = files[f"{project.root}/requirements.txt"]
        assert "fastapi" in requirements and "pymongo" in requirements
        assert ("wasmtime==" in requirements) == project.runs_code
        assert "framework" not in config  # the project's own "python" preset, like the single deployment
        assert config["regions"] == ["bom1"]  # next to the Atlas clusters (ap-south-1)


def test_the_layout_script_knows_every_project_without_importing_the_app() -> None:
    script = (REPO_ROOT / "scripts" / "deploy_layout.py").read_text(encoding="utf-8")
    keys = re.search(r"PROJECT_KEYS = (\(.*?\))", script).group(1)
    assert eval(keys) == tuple(project.key for project in (WEB, *BACKENDS))  # noqa: S307 - a literal tuple
    header = script.split("def ")[0]
    assert "from codeleaf.app" not in header and "import codeleaf.app" not in header  # no fastapi in the web build


def test_the_build_steps_need_only_the_standard_library(tmp_path: Path) -> None:
    """Vercel runs a project's build command before (web: without) the app's packages are importable."""
    import subprocess
    import sys

    blocker = tmp_path / "sitecustomize.py"
    blocker.write_text("import sys\nfor name in ('fastapi', 'starlette', 'pydantic', 'pymongo', 'structlog'):\n"
                       "    sys.modules[name] = None\n", encoding="utf-8")
    check = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "deploy_layout.py"), "check"],
                           capture_output=True, text=True, env={"PYTHONPATH": str(tmp_path), "SYSTEMROOT": "C:\\Windows",
                                                                "PATH": ""})
    assert check.returncode == 0, check.stdout + check.stderr


def test_the_ignored_build_step_compares_with_the_last_deployment() -> None:
    files = _files()
    for project in (WEB, *BACKENDS):
        script = files[f"{project.root}/ignore.sh"]
        assert '"${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}" HEAD' in script
        assert script.splitlines()[-1].startswith('[ "$VERCEL_GIT_PREVIOUS_SHA" != "$VERCEL_GIT_COMMIT_SHA" ] && ')
