from __future__ import annotations

from codeleaf.common.http.schema import ApiModel


class DrainOut(ApiModel):
    finished: int


class QueuedJobOut(ApiModel):
    id: str
    state: str
    position: int | None = None
    estimated_wait_seconds: int | None = None


class JobAcceptedOut(ApiModel):
    """The ``202`` body: the job is still queued or running; poll again."""

    job: QueuedJobOut
