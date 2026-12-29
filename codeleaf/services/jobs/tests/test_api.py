"""HTTP: following a job and the drain webhook."""

from __future__ import annotations

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.jobs import JobContext, JobRejected
from codeleaf.services.jobs.tests.support import Jobs


def test_the_owner_follows_a_queued_job_until_its_result(jobs: Jobs) -> None:
    client = jobs.h.login_as("u1")
    jobs.block_slots()
    view = jobs.submit(payload={"x": 7})

    waiting = client.get(f"/api/v1/jobs/{view.id}")
    assert waiting.status_code == 202
    assert waiting.json() == {"job": {"id": view.id, "state": "queued", "position": 0,
                                       "estimatedWaitSeconds": 2}}  # one slot, no recent run times to go by

    jobs.free_slots()
    done = client.get(f"/api/v1/jobs/{view.id}")  # the poll itself runs the job
    assert done.status_code == 200
    assert done.json() == {"echo": {"x": 7}, "attempt": 1}


def test_other_users_and_anonymous_callers_get_404(jobs: Jobs) -> None:
    view = jobs.submit(wait=5)

    for client in (jobs.h.login_as("u2"), jobs.h.anonymous()):
        response = client.get(f"/api/v1/jobs/{view.id}")
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "NOT_FOUND"
    assert jobs.h.login_as("u1").get("/api/v1/jobs/job_does_not_exist").status_code == 404


def test_anonymous_owners_are_identified_by_socket_address_not_forwarded_headers(jobs: Jobs) -> None:
    client = jobs.h.anonymous()
    view = jobs.submit(owner="ip:testclient", wait=5)

    assert client.get(f"/api/v1/jobs/{view.id}").status_code == 200
    spoofed = jobs.submit(owner="ip:9.9.9.9", wait=5)
    assert client.get(f"/api/v1/jobs/{spoofed.id}", headers={"X-Forwarded-For": "9.9.9.9"}).status_code == 404


def test_a_failed_job_answers_with_its_own_status_and_code(jobs: Jobs) -> None:
    @jobs.handler("test.rejected")
    def rejected(ctx: JobContext) -> None:
        raise JobRejected("EXAM_ENDED", "The exam has ended", status=409)

    view = jobs.submit("test.rejected", wait=5)
    response = jobs.h.login_as("u1").get(f"/api/v1/jobs/{view.id}")

    assert response.status_code == 409
    assert response.json() == {"error": {"code": "EXAM_ENDED", "message": "The exam has ended"}}


def test_a_superseded_job_answers_409(jobs: Jobs) -> None:
    jobs.block_slots()
    old = jobs.submit(supersede_scope="s")
    jobs.submit(supersede_scope="s")

    response = jobs.h.login_as("u1").get(f"/api/v1/jobs/{old.id}")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "JOB_SUPERSEDED"


@pytest.mark.parametrize("secret_var", ["JOBS_DRAIN_SECRET", "EXAM_GRADING_DRAIN_SECRET"])
def test_drain_webhook_needs_the_shared_secret(secret_var: str) -> None:
    jobs = Jobs(Harness(services=["jobs"], env={secret_var: "s3cret"}))
    jobs.registry.register("test.echo", lambda ctx: {"ok": True})
    jobs.block_slots()
    jobs.submit()
    jobs.submit()
    jobs.free_slots()
    client = jobs.h.anonymous()

    assert client.post("/api/v1/jobs/drain").status_code == 404
    wrong = client.post("/api/v1/jobs/drain", headers={"X-Drain-Secret": "nope"})
    assert wrong.status_code == 404 and wrong.json()["error"]["code"] == "NOT_FOUND"

    response = client.post("/api/v1/jobs/drain", headers={"X-Drain-Secret": "s3cret"})
    assert response.status_code == 200 and response.json() == {"finished": 2}


def test_drain_webhook_is_hidden_when_no_secret_is_configured(harness: Harness) -> None:
    response = harness.anonymous().post("/api/v1/jobs/drain", headers={"X-Drain-Secret": ""})
    assert response.status_code == 404
    assert harness.anonymous().post("/api/v1/jobs/drain", headers={"X-Drain-Secret": "anything"}).status_code == 404


def test_job_polls_are_rate_limited() -> None:
    jobs = Jobs(Harness(services=["jobs"], settings={"rate_limits_enabled": True}))
    jobs.registry.register("test.echo", lambda ctx: {"ok": True})
    view = jobs.submit(wait=5)
    client = jobs.h.login_as("u1")

    statuses = [client.get(f"/api/v1/jobs/{view.id}").status_code for _ in range(61)]
    assert statuses.count(200) == 60 and statuses[-1] == 429, statuses
