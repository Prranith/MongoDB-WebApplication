from __future__ import annotations

import time

import httpx
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.ratelimit import RateLimiter, RateRule
from codeleaf.common.telemetry import RequestLog
from codeleaf.services.admin.config import DeploymentConfig
from codeleaf.services.admin.infrastructure.probes import VercelDeploymentInfo
from codeleaf.services.admin.tests.fakes import Console, all_fakes, console


def _record(harness, status: int, subject: str = "user:u1", path: str = "/api/v1/runs") -> None:
    harness.container.resolve(RequestLog).record(method="POST", path=path, route=path, status=status,
                                                 duration_ms=5, subject=subject, correlation_id="c")


def test_overview_combines_every_enabled_service() -> None:
    harness = console(fakes=all_fakes())
    body = Console(harness).get("/api/v1/admin/overview?window=600").json()

    assert body["counts"]["users"] == {"users": 3, "activeSessions": 6}
    assert body["counts"]["exams"]["exams"] == 5
    assert body["counts"]["meetings"] == {"open": 1}
    assert body["jobs"]["windowSeconds"] == 600
    assert body["requests"]["windowSeconds"] == 600
    assert "admin.login" in body["rateLimits"]["rules"]
    assert "admin" in body["services"]["enabled"]
    assert body["services"]["capabilities"] == {"identity": True, "exam": True, "meeting": True, "jobs": True,
                                                "media": True}
    assert body["process"]["pid"] and body["instances"][0]["current"] is True


def test_admin_starts_alone_and_degrades_each_section_to_503() -> None:
    harness = console()
    admin = Console(harness)

    overview = admin.get("/api/v1/admin/overview").json()
    assert overview["counts"] == {"users": None, "exams": None, "meetings": None} and overview["jobs"] is None
    for path, service in [("/api/v1/admin/users", "identity"), ("/api/v1/admin/users/u1", "identity"),
                          ("/api/v1/admin/exams", "exam"), ("/api/v1/admin/exams/12345678900", "exam"),
                          ("/api/v1/admin/meetings", "meeting"), ("/api/v1/admin/jobs", "jobs"),
                          ("/api/v1/admin/jobs/stats", "jobs"), ("/api/v1/admin/queue/settings", "jobs")]:
        response = admin.get(path)
        assert response.status_code == 503, path
        assert response.json()["error"] == {"code": "SERVICE_UNAVAILABLE",
                                            "message": f"The {service} service is not enabled",
                                            "details": {"service": service}}
    assert admin.write("POST", "/api/v1/admin/jobs/job_1/retry").status_code == 503
    assert admin.get("/api/v1/admin/audit").json()["auth"] is None
    assert admin.get("/api/v1/admin/rate-limits").status_code == 200
    assert admin.get("/api/v1/admin/services").status_code == 200


def test_rate_limits_can_be_retuned_live_and_show_blocked_callers() -> None:
    harness = console(settings={"rate_limits_enabled": True})
    admin = Console(harness)
    _record(harness, 429)
    _record(harness, 429)
    _record(harness, 500)

    view = admin.get("/api/v1/admin/rate-limits").json()
    assert view["blockedLastHour"][0]["subject"] == "user:u1" and view["blockedLastHour"][0]["count"] == 2

    patched = admin.write("PATCH", "/api/v1/admin/rate-limits",
                          json={"rules": {"admin.login": {"burst": 3, "every": 20}}})
    assert patched.status_code == 200
    assert patched.json()["rules"]["admin.login"]["burst"] == 3
    assert harness.container.resolve(RateLimiter).enabled() is True  # a rules-only patch keeps the switch

    assert admin.write("PATCH", "/api/v1/admin/rate-limits", json={"enabled": False}).json()["enabled"] is False
    assert admin.write("PATCH", "/api/v1/admin/rate-limits",
                       json={"rules": {"nope": {"burst": 3, "every": 20}}}).status_code == 422
    assert admin.write("PATCH", "/api/v1/admin/rate-limits",
                       json={"rules": {"admin.login": {"burst": 0, "every": 20}}}).status_code == 422
    assert admin.write("PATCH", "/api/v1/admin/rate-limits", json={}).status_code == 422


def test_the_load_settings_and_reading_are_shown_changed_reset_and_audited() -> None:
    harness = console(settings={"rate_limits_enabled": True})
    admin = Console(harness)
    path = "/api/v1/admin/rate-limits"
    view = admin.get(path).json()

    assert view["adaptive"]["enabled"] is True and view["adaptive"]["limits"]["floor"] == {"min": 0.25, "max": 1.0}
    assert set(view["load"]) == {"available", "level", "multiplier", "pressure", "cause", "signals", "measuredAt"}
    assert view["effective"]["admin.login"] == {"burst": 6, "every": 50.0, "adaptive": False}

    patched = admin.write("PATCH", path, json={"adaptive": {"floor": 0.8, "enabled": False}})
    assert patched.status_code == 200
    assert patched.json()["adaptive"]["floor"] == 0.8 and patched.json()["load"]["multiplier"] == 1.0
    trail = admin.get("/api/v1/admin/audit").json()["admin"]
    entry = next(row for row in trail if row["action"] == "rate_limits.update")
    assert entry["metadata"]["adaptive"] == {"floor": 0.8, "enabled": False}

    for bad in ({"floor": 5}, {"nope": 1}, {"busyAbove": 0.1}):
        assert admin.write("PATCH", path, json={"adaptive": bad}).status_code == 422, bad
    assert admin.get(path).json()["adaptive"]["floor"] == 0.8
    assert admin.write("PATCH", path, json={"adaptive": None}).json()["adaptive"]["floor"] == 0.5


def test_a_rejected_rate_limit_change_leaves_every_rule_as_it_was() -> None:
    """Regression: a PATCH refused with 422 used to take effect anyway until the cache refreshed."""
    harness = console(settings={"rate_limits_enabled": True})
    admin = Console(harness)
    limiter = harness.container.resolve(RateLimiter)
    other = "test.other"
    limiter.define(other, RateRule(burst=10, every=6))
    before = admin.get("/api/v1/admin/rate-limits").json()["rules"]

    for rules in ({"admin.login": {"burst": 3, "every": 20}, "nope": {"burst": 3, "every": 20}},
                  {"admin.login": {"burst": 3, "every": 20}, other: {"burst": 0, "every": 20}},
                  {other: {"burst": 4, "every": 30}, "admin.login": {"burst": 5, "every": "soon"}}):
        refused = admin.write("PATCH", "/api/v1/admin/rate-limits", json={"rules": rules})
        assert refused.status_code == 422, rules
        assert admin.get("/api/v1/admin/rate-limits").json()["rules"] == before
        assert limiter.rules()["admin.login"].burst == before["admin.login"]["burst"]

    harness.clock.advance(3600)  # past any settings cache: the stored values are unchanged too
    assert admin.get("/api/v1/admin/rate-limits").json()["rules"] == before


def test_instances_list_carries_a_cpu_reading_for_this_instance() -> None:
    """Regression: the instances table always showed blank CPU for the current instance."""
    harness = console()
    time.sleep(0.3)  # longer than the sampler's shortest measuring window
    body = Console(harness).get("/api/v1/admin/instances").json()

    row = next(r for r in body["instances"] if r["current"])
    assert isinstance(body["current"]["cpuPercent"], float)
    assert isinstance(row["cpuPercent"], float)


def test_request_log_filters_and_pages() -> None:
    harness = console()
    admin = Console(harness)
    _record(harness, 500, subject="user:u2", path="/api/v1/exams/1")
    harness.clock.advance(1)
    _record(harness, 200, subject="user:u2", path="/api/v1/exams/2")

    body = admin.get("/api/v1/admin/requests?subject=user:u2&minStatus=500").json()
    assert [r["path"] for r in body["items"]] == ["/api/v1/exams/1"]
    page = admin.get("/api/v1/admin/requests?subject=user:u2&limit=1").json()
    assert page["items"][0]["path"] == "/api/v1/exams/2" and page["nextCursor"]
    older = admin.get(f"/api/v1/admin/requests?subject=user:u2&limit=1&cursor={page['nextCursor']}").json()
    assert older["items"][0]["path"] == "/api/v1/exams/1"
    assert admin.get("/api/v1/admin/requests?path=exams").status_code == 422


def test_services_report_flags_integrations_without_revealing_secrets() -> None:
    secret = "gsk_super_secret_value"
    harness = console(env={"GROQ_API_KEY": secret, "GMAIL_SMTP_APP_PASSWORD": "pw-123456",
                           "VERCEL_GIT_COMMIT_SHA": "0123456789abcdef"})
    response = Console(harness).get("/api/v1/admin/services")
    body = response.json()

    flags = {i["name"]: i["configured"] for i in body["integrations"]}
    assert flags["Groq"] and flags["SMTP e-mail"] and not flags["Google Gemini"]
    assert body["database"]["status"] == "memory"
    assert body["deployment"]["commit"] == "0123456789ab"
    assert secret not in response.text and "pw-123456" not in response.text


def test_services_report_lists_collections_runtimes_and_caches() -> None:
    body = Console(console()).get("/api/v1/admin/services").json()

    database = body["database"]
    assert database["pingMs"] is not None and database["server"].get("version")
    admin_db = next(db for db in database["databases"] if any(c["name"] == "audit_events"
                                                             for c in db["collectionStats"]))
    assert all(isinstance(c.get("count"), int) for c in admin_db["collectionStats"])
    assert database["pool"]["maxPoolSize"] is None  # in memory: no real pool
    assert set(body["runtimes"]) == {"wasmRuntimes", "jdk", "javaOnPath", "quickjs"}
    assert body["cache"]["backend"] == "MemoryCacheBackend" and body["cache"]["entries"] >= 0


def test_audit_lists_admin_entries_and_identity_auth_events() -> None:
    harness = console(fakes=all_fakes())
    body = Console(harness).get("/api/v1/admin/audit?limit=10").json()

    assert body["admin"][0]["action"] == "admin.sign_in"
    assert body["auth"] == [{"type": "sign_in", "email": "u1@example.com", "createdAt": "2026-12-01T09:00:00Z"}]


@pytest.mark.parametrize("status_code", [200, 500])
def test_vercel_deployments_are_fetched_with_the_token_and_cached(status_code: int) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        payload = {"deployments": [{"url": "app.vercel.app", "state": "READY", "created": 1767225600000,
                                    "meta": {"githubCommitSha": "abcdef1234567890"}}]}
        return httpx.Response(status_code, json=payload)

    config = DeploymentConfig(vercel_api_token="tok", vercel_project_id="prj", vercel_team_id="team")
    info = VercelDeploymentInfo(config, FrozenClock(), client=httpx.Client(transport=httpx.MockTransport(handler)))
    first = info.describe()
    info.describe()

    assert len(seen) == 1
    assert seen[0].headers["Authorization"] == "Bearer tok"
    assert seen[0].url.params["teamId"] == "team"
    assert "tok" not in str(first)
    if status_code == 200:
        assert first["deployments"][0] == {"url": "app.vercel.app", "state": "READY", "target": None,
                                           "createdAt": "2026-01-01T00:00:00Z", "commit": "abcdef123456",
                                           "message": ""}
    else:
        assert first["deployments"] == []
