"""Recent request traffic as a load signal, sampled from the shared request log."""

from __future__ import annotations

from datetime import timedelta

from pymongo import DESCENDING
from pymongo.collection import Collection

from codeleaf.common.clock import Clock, SystemClock, as_utc
from codeleaf.common.load import LoadSignals


class RequestTraffic:
    """A :class:`~codeleaf.common.load.LoadSource` over the ``request_log`` collection.

    Reads the newest ``SAMPLE`` rows of the last minute (the ``at_desc`` index),
    so the cost is bounded however heavy the traffic is. A full sample means the
    rate is taken over the time those rows span instead of the whole minute.
    ``active_callers`` counts the callers in the sample.
    """

    WINDOW_SECONDS = 60
    SAMPLE = 300
    MAX_TIME_MS = 800

    def __init__(self, collection: Collection, clock: Clock | None = None) -> None:
        self._collection = collection
        self._clock = clock or SystemClock()

    def read_load(self) -> LoadSignals:
        now = self._clock.now()
        rows = list(self._collection.find({"at": {"$gte": now - timedelta(seconds=self.WINDOW_SECONDS)}},
                                          {"_id": 0, "at": 1, "subject": 1})
                    .sort("at", DESCENDING).limit(self.SAMPLE).max_time_ms(self.MAX_TIME_MS))
        span = float(self.WINDOW_SECONDS)
        if len(rows) == self.SAMPLE:
            span = max(0.5, (now - as_utc(rows[-1]["at"])).total_seconds())
        return LoadSignals(requests_per_minute=round(len(rows) * 60 / span),
                           active_callers=len({row.get("subject") for row in rows if row.get("subject")}))
