"""Wires the identity service into the platform.

Provides: PrincipalResolver (session cookie -> caller), UserDirectory, IdentityAdmin, AccountAdmin.
Requires: Mailer (verification codes and reset links).
Publishes: UserRegistered, UserDeleted.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from codeleaf.common.http.edge_cache import SLOW_CHANGING, EdgeCacheRule
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.security import PrincipalResolver
from codeleaf.contracts.identity import AccountAdmin, IdentityAdmin, UserDirectory
from codeleaf.contracts.notification import Mailer
from codeleaf.services.identity.api.cookies import SessionCookie
from codeleaf.services.identity.api.router import RATE_RULES, IdentityUseCases, build_router
from codeleaf.services.identity.application.account_admin import AccountAdminService
from codeleaf.services.identity.application.account_emails import AccountEmails
from codeleaf.services.identity.application.audit import AuthAudit
from codeleaf.services.identity.application.colleges import CollegeDirectory
from codeleaf.services.identity.application.deletion import AccountDeletion
from codeleaf.services.identity.application.directory import IdentityAdminService, UserDirectoryService
from codeleaf.services.identity.application.login import LoginService
from codeleaf.services.identity.application.passwords import PasswordService
from codeleaf.services.identity.application.profiles import ProfileService
from codeleaf.services.identity.application.sessions import SessionManager
from codeleaf.services.identity.application.signup import SignupService
from codeleaf.services.identity.application.tokens import TokenDigests
from codeleaf.services.identity.application.verification_codes import OtpPolicy, VerificationCodeIssuer
from codeleaf.services.identity.config import IdentityConfig
from codeleaf.services.identity.domain.policies import PasswordPolicy, ProfilePolicy
from codeleaf.services.identity.infrastructure.colleges import FileCollegeSource, MongoCollegeStore
from codeleaf.services.identity.infrastructure.mongo_records import (
    MongoAuthEventLog,
    MongoPasswordResetRepository,
    MongoPendingSignupRepository,
    prepare_auth_events,
    prepare_password_resets,
    prepare_pending_signups,
)
from codeleaf.services.identity.infrastructure.mongo_sessions import (
    MongoSessionActivity,
    MongoSessionRepository,
    prepare_sessions,
)
from codeleaf.services.identity.infrastructure.mongo_users import MongoUserRepository, MongoUserSearch, prepare_users
from codeleaf.services.identity.infrastructure.password_hashing import WerkzeugCompatibleHasher
from codeleaf.services.identity.infrastructure.randomness import SystemSecrets


@dataclass(frozen=True)
class _Stores:
    """The service's Mongo adapters, opened once (indexes prepared) on its own database."""

    users: MongoUserRepository
    user_search: MongoUserSearch
    sessions: MongoSessionRepository
    activity: MongoSessionActivity
    pending: MongoPendingSignupRepository
    resets: MongoPasswordResetRepository
    auth_events: MongoAuthEventLog
    colleges: MongoCollegeStore

    @classmethod
    def open(cls, db, config: IdentityConfig) -> _Stores:
        users_collection, sessions_collection = prepare_users(db["users"]), prepare_sessions(db["sessions"])
        return cls(
            users=MongoUserRepository(users_collection),
            user_search=MongoUserSearch(users_collection),
            sessions=MongoSessionRepository(sessions_collection),
            activity=MongoSessionActivity(sessions_collection),
            pending=MongoPendingSignupRepository(prepare_pending_signups(db["pending_signups"])),
            resets=MongoPasswordResetRepository(prepare_password_resets(db["password_resets"])),
            auth_events=MongoAuthEventLog(prepare_auth_events(db["auth_events"]),
                                          retention=timedelta(days=config.audit_retention_days)),
            colleges=MongoCollegeStore(db["colleges"]),
        )


class Module(ServiceModule):
    name = "identity"
    provides = (PrincipalResolver, UserDirectory, IdentityAdmin, AccountAdmin)
    requires = (Mailer,)

    def __init__(self) -> None:
        self._use_cases: IdentityUseCases | None = None
        self._cookie: SessionCookie | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = IdentityConfig.from_env(ctx.env)
        stores = _Stores.open(ctx.mongo.database(config.database), config)
        clock = ctx.clock
        users, user_search, pending, resets = stores.users, stores.user_search, stores.pending, stores.resets
        hasher = WerkzeugCompatibleHasher()
        secrets = SystemSecrets()
        digests = TokenDigests(ctx.settings.secret_key)
        audit = AuthAudit(stores.auth_events, clock)
        emails = AccountEmails(ctx.container.resolve(Mailer), public_base_url=ctx.settings.public_base_url)
        password_policy = PasswordPolicy(min_length=config.min_password_length)
        colleges = CollegeDirectory(FileCollegeSource(), stores.colleges, clock,
                                    cache_seconds=config.college_cache_seconds)
        sessions = SessionManager(stores.sessions, users, secrets, clock,
                                  ttl=timedelta(days=ctx.settings.session_ttl_days),
                                  cache_seconds=config.principal_cache_seconds,
                                  touch_interval_seconds=config.last_seen_interval_seconds)
        otp = OtpPolicy(ttl=timedelta(minutes=config.otp_ttl_minutes), max_attempts=config.otp_max_attempts)
        codes = VerificationCodeIssuer(secrets=secrets, digests=digests, emails=emails, otp=otp, pending=pending,
                                       clock=clock)
        deletion = AccountDeletion(users=users, sessions=sessions, pending=pending, resets=resets, audit=audit,
                                   events=ctx.events)

        passwords = PasswordService(
            users=users, resets=resets, hasher=hasher, policy=password_policy, digests=digests, secrets=secrets,
            emails=emails, sessions=sessions, audit=audit, clock=clock,
            reset_ttl=timedelta(minutes=config.reset_ttl_minutes))
        ctx.container.provide(AccountAdmin, AccountAdminService(
            users=users, activity=stores.activity, sessions=sessions, passwords=passwords, policy=ProfilePolicy(),
            colleges=colleges, hasher=hasher, secrets=secrets, audit=audit, events=ctx.events, clock=clock))

        self._use_cases = IdentityUseCases(
            signup=SignupService(
                users=users, pending=pending, hasher=hasher, password_policy=password_policy,
                otp=otp, digests=digests, codes=codes, sessions=sessions, colleges=colleges, audit=audit,
                events=ctx.events, clock=clock),
            login=LoginService(users=users, hasher=hasher, sessions=sessions, audit=audit, clock=clock),
            passwords=passwords,
            profiles=ProfileService(users=users, search=user_search, policy=ProfilePolicy(), colleges=colleges,
                                    clock=clock),
            deletion=deletion,
            colleges=colleges,
        )
        self._cookie = SessionCookie(name=ctx.settings.session_cookie_name, secure=ctx.settings.cookie_secure,
                                     max_age_seconds=int(sessions.ttl.total_seconds()))

        self._provide_contracts(ctx, stores, sessions, deletion)
        for rule_name, rule in RATE_RULES.items():
            ctx.rate_limiter.define(rule_name, rule)

    @staticmethod
    def _provide_contracts(ctx: ServiceContext, stores: _Stores, sessions: SessionManager,
                           deletion: AccountDeletion) -> None:
        ctx.container.provide(PrincipalResolver, sessions)
        ctx.container.provide(UserDirectory, UserDirectoryService(stores.users, stores.user_search))
        ctx.container.provide(IdentityAdmin, IdentityAdminService(
            users=stores.users, search=stores.user_search, sessions=sessions, activity=stores.activity,
            pending=stores.pending, auth_events=stores.auth_events, deletion=deletion, clock=ctx.clock))

    def edge_cache(self) -> tuple[EdgeCacheRule, ...]:
        # Public; grows when a user signs up with a new college. The server caches it for 5 minutes too.
        return (EdgeCacheRule(r"/api/v1/colleges", SLOW_CHANGING),)

    def routers(self, ctx: ServiceContext):
        return [build_router(self._use_cases, ctx.rate_limiter, self._cookie)]
