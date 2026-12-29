"""The job queue in the console (needs the jobs service).

GET   /api/v1/admin/jobs               recent jobs (state, before|cursor, limit)
GET   /api/v1/admin/jobs/stats         throughput and latency (window seconds)
GET   /api/v1/admin/jobs/{id}          one job with payload and result
POST  /api/v1/admin/jobs/{id}/retry    re-queue a failed or superseded job
POST  /api/v1/admin/jobs/{id}/cancel   stop a job that is still waiting
POST  /api/v1/admin/jobs/bulk          {"action": "retry"|"cancel", "ids"?: [up to 100] or "kind"?, "limit"?}
POST  /api/v1/admin/jobs/purge         {"olderThanHours", "states"?, "limit"?}: delete finished jobs (super admin)
GET   /api/v1/admin/queue/settings     live queue settings
PATCH /api/v1/admin/queue/settings     change some of them
POST  /api/v1/admin/queue/drain        run waiting jobs now -> {"ran", "queuedBefore", "queuedAfter"}
"""

from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Query

from codeleaf.common.pagination import clamp_limit
from codeleaf.services.admin.api.control_schemas import BulkJobsIn, PurgeJobsIn
from codeleaf.services.admin.api.guard import AdminGuard
from codeleaf.services.admin.api.schemas import TimePageOut
from codeleaf.services.admin.api.wire import parse_before, to_wire
from codeleaf.services.admin.application.jobs import JobAdministration
from codeleaf.services.admin.domain.model import AdminActor


def build_jobs_router(jobs: JobAdministration, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin", tags=["admin"])
    Operator = Annotated[AdminActor, Depends(guard.operator)]

    @router.get("/jobs", response_model=TimePageOut, dependencies=[Depends(guard.viewer)])
    def list_jobs(state: str = "", before: str | None = None, cursor: str | None = None,
                  limit: int | None = None) -> TimePageOut:
        page = jobs.list(state=state, before=parse_before(before, cursor),
                         limit=clamp_limit(limit, default=50, maximum=200))
        return TimePageOut.of(page)

    @router.get("/jobs/stats", dependencies=[Depends(guard.viewer)])
    def job_stats(window: int = Query(3600, ge=60, le=7 * 86400)) -> dict[str, Any]:
        return to_wire(jobs.stats(window))

    @router.get("/jobs/{job_id}", dependencies=[Depends(guard.viewer)])
    def job_detail(job_id: str) -> dict[str, Any]:
        return to_wire(jobs.detail(job_id))

    @router.post("/jobs/{job_id}/retry")
    def retry_job(job_id: str, actor: Operator) -> dict[str, Any]:
        return to_wire(jobs.retry(actor, job_id))

    @router.post("/jobs/{job_id}/cancel")
    def cancel_job(job_id: str, actor: Operator) -> dict[str, Any]:
        return to_wire(jobs.cancel(actor, job_id))

    @router.post("/jobs/bulk")
    def change_many(body: BulkJobsIn, actor: Operator) -> dict[str, Any]:
        return jobs.bulk(actor, body.action, ids=body.ids, kind=body.kind, limit=body.limit)

    @router.post("/jobs/purge")
    def purge_jobs(body: PurgeJobsIn, actor: Annotated[AdminActor, Depends(guard.super_admin)]) -> dict[str, int]:
        return {"purged": jobs.purge(actor, older_than_hours=body.older_than_hours, states=body.states,
                                     limit=body.limit)}

    @router.post("/queue/drain")
    def drain_queue(actor: Operator) -> dict[str, Any]:
        return to_wire(jobs.drain(actor))

    @router.get("/queue/settings", dependencies=[Depends(guard.viewer)])
    def queue_settings() -> dict[str, Any]:
        return to_wire(jobs.queue_settings())

    @router.patch("/queue/settings")
    def update_queue_settings(changes: Annotated[dict[str, Any], Body()],
                              actor: Operator) -> dict[str, Any]:
        return to_wire(jobs.update_queue_settings(actor, changes))

    return router
