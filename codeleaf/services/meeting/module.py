"""Wires the meeting service into the platform.

Provides: ``MeetingAdmin``.
Requires: ``RoomIdRegistry`` (meeting numbers share the exam number space).
Publishes: ``MeetingClosed`` (host ended it or an operator closed it; a room emptied by
           leaving expires quietly after MEETING_EMPTY_GRACE_SECONDS).
Listens:  ``UserDeleted`` (drops the account from rooms and clears its ownership);
          ``MeetingClosed`` (closes the room on the media server, when one is configured).
"""

from __future__ import annotations

from datetime import timedelta

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.events import MeetingClosed, UserDeleted
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.contracts.room_ids import RoomIdRegistry, RoomKind
from codeleaf.services.meeting.api.router import CREATE_RULE, EVENT_RULE, MeetingUseCases, build_router
from codeleaf.services.meeting.application.activity import ActivityService
from codeleaf.services.meeting.application.admin import MeetingAdminService
from codeleaf.services.meeting.application.lifecycle import MeetingLifecycle
from codeleaf.services.meeting.application.media import MediaAccess
from codeleaf.services.meeting.application.mutations import MeetingMutator, Retention
from codeleaf.services.meeting.application.roster import RosterService
from codeleaf.services.meeting.config import MeetingConfig
from codeleaf.services.meeting.domain.activity import default_event_policies
from codeleaf.services.meeting.domain.media_mode import MediaModePolicy
from codeleaf.services.meeting.domain.roster import EarliestJoinerSuccession, Roster, default_join_rules
from codeleaf.services.meeting.infrastructure.livekit import LiveKitServer
from codeleaf.services.meeting.infrastructure.mongo_meetings import (
    MongoMeetingActivityLog,
    MongoMeetingCatalog,
    MongoMeetingStore,
    prepare_meetings,
)
from codeleaf.services.meeting.infrastructure.room_directory import MeetingRoomDirectory


class Module(ServiceModule):
    name = "meeting"
    provides = (MeetingAdmin,)
    requires = (RoomIdRegistry,)

    def __init__(self) -> None:
        self._use_cases: MeetingUseCases | None = None
        self._directory: MeetingRoomDirectory | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = MeetingConfig.from_env(ctx.env)
        meetings = prepare_meetings(ctx.mongo.database(config.database))
        store, catalog = MongoMeetingStore(meetings, ctx.clock), MongoMeetingCatalog(meetings)
        activity_log = MongoMeetingActivityLog(meetings)
        retention = Retention(ctx.clock, config.retention_seconds, empty_grace_seconds=config.empty_grace_seconds)
        mutator = MeetingMutator(store, retention, ctx.events, attempts=config.update_attempts)
        roster = Roster(default_join_rules(), EarliestJoinerSuccession(),
                        stale_after=timedelta(seconds=config.stale_peer_seconds) if config.stale_peer_seconds else None,
                        media=MediaModePolicy(available=config.has_media_server, sfu_from=config.sfu_from,
                                              mesh_at=config.mesh_at))
        media = MediaAccess(store, LiveKitServer(
            url=config.livekit_url, api_key=config.livekit_api_key, api_secret=config.livekit_api_secret,
            clock=ctx.clock) if config.has_media_server else None)
        lifecycle = MeetingLifecycle(store, ctx.container.resolve(RoomIdRegistry), mutator, roster,
                                     retention, ctx.clock, media)
        self._use_cases = MeetingUseCases(
            lifecycle=lifecycle,
            roster=RosterService(store, catalog, mutator, roster, ctx.clock, media),
            activity=ActivityService(store, activity_log, default_event_policies(), retention, ctx.clock,
                                     events_kept=config.events_kept),
            media=media,
        )
        self._directory = MeetingRoomDirectory(store)
        ctx.container.provide(MeetingAdmin, MeetingAdminService(store, activity_log, catalog, lifecycle))
        ctx.rate_limiter.define(EVENT_RULE, RateRule(burst=20, every=1, description="Meeting chat and reactions"))
        ctx.rate_limiter.define(CREATE_RULE, RateRule(burst=5, every=30, description="Meeting creation"))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._use_cases, ctx.rate_limiter)]

    def start(self, ctx: ServiceContext) -> None:
        ctx.container.resolve(RoomIdRegistry).register_directory(RoomKind.MEETING, self._directory)
        ctx.events.subscribe(UserDeleted, self._use_cases.roster.on_user_deleted)
        ctx.events.subscribe(MeetingClosed, self._use_cases.media.on_meeting_closed)
