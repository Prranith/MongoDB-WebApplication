"""Wires the notification service into the platform.

Provides: Mailer (branded layout + configured transport).
Optional: ExamDirectory (exam facts, results), UserDirectory (mentor address); resolved lazily.
Listens:  ExamScheduled, ExamStarted, ExamEnded, ExamEmailRequested (the mentor's manual email action).
"""

from __future__ import annotations

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.contracts.events import ExamEmailRequested, ExamEnded, ExamScheduled, ExamStarted
from codeleaf.contracts.exam import ExamDirectory
from codeleaf.contracts.identity import UserDirectory
from codeleaf.contracts.notification import Mailer
from codeleaf.services.notification.api.router import RATE_RULES, build_router
from codeleaf.services.notification.application.exam_details_email import ExamDetailsEmail
from codeleaf.services.notification.application.exam_gateway import ExamGateway
from codeleaf.services.notification.application.exam_messages import ExamMessageBuilder
from codeleaf.services.notification.application.exam_notifications import ExamNotificationService
from codeleaf.services.notification.application.exam_results_email import ExamResultsEmail
from codeleaf.services.notification.application.links import AppLinks
from codeleaf.services.notification.application.mailer import BrandedMailer
from codeleaf.services.notification.application.tracked_delivery import TrackedDelivery
from codeleaf.services.notification.config import NotificationConfig
from codeleaf.services.notification.infrastructure.assets import FileBrandAssets
from codeleaf.services.notification.infrastructure.mongo_log import MongoNotificationLog, prepare_notification_log
from codeleaf.services.notification.infrastructure.transports.factory import TransportContext, TransportFactory


class Module(ServiceModule):
    name = "notification"
    provides = (Mailer,)
    optional = (ExamDirectory, UserDirectory)

    def __init__(self) -> None:
        self._exam_notifications: ExamNotificationService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = NotificationConfig.from_env(ctx.env)
        transport = TransportFactory().build(TransportContext(config=config, clock=ctx.clock,
                                                              production=ctx.settings.is_production))
        assets = FileBrandAssets()
        mailer = BrandedMailer(transport, assets)
        links = AppLinks(ctx.settings.public_base_url, ctx.settings.secret_key, ctx.clock)
        exams = ExamGateway(ctx.container.lazy(ExamDirectory))
        messages = ExamMessageBuilder(exams=exams, users=ctx.container.lazy(UserDirectory), assets=assets,
                                      details_email=ExamDetailsEmail(links), results_email=ExamResultsEmail(links),
                                      clock=ctx.clock)
        log_collection = prepare_notification_log(ctx.mongo.database(config.database)["notification_log"])
        delivery = TrackedDelivery(mailer=mailer, log_store=MongoNotificationLog(log_collection), clock=ctx.clock)
        self._exam_notifications = ExamNotificationService(messages=messages, delivery=delivery, exams=exams,
                                                           clock=ctx.clock)
        ctx.container.provide(Mailer, mailer)
        for rule_name, rule in RATE_RULES.items():
            ctx.rate_limiter.define(rule_name, rule)

    def routers(self, ctx: ServiceContext):
        return [build_router(self._exam_notifications, ctx.rate_limiter)]

    def start(self, ctx: ServiceContext) -> None:
        ctx.events.subscribe(ExamScheduled, self._exam_notifications.on_scheduled)
        ctx.events.subscribe(ExamStarted, self._exam_notifications.on_started)
        ctx.events.subscribe(ExamEnded, self._exam_notifications.on_ended)
        ctx.events.subscribe(ExamEmailRequested, self._exam_notifications.on_email_requested)
