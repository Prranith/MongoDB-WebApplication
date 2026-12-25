"""Wires the grading service into the platform.

Provides: Grader.
Requires: CodeExecutor.
Optional: MongoQueryEngine, SqlQueryEngine (resolved per grading call).
No HTTP routes: exam calls the Grader contract.
"""

from __future__ import annotations

from collections.abc import Callable

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.contracts.assessment import Grader
from codeleaf.contracts.execution import CodeExecutor, Language
from codeleaf.contracts.query_engines import MongoQueryEngine, SqlQueryEngine
from codeleaf.services.grading.application.code_runner import CodeRunner
from codeleaf.services.grading.application.grader import GradingService
from codeleaf.services.grading.application.registry import DriverMergerRegistry, QuestionGraderRegistry
from codeleaf.services.grading.application.strategies.coding import CodingGrader
from codeleaf.services.grading.application.strategies.mcq import McqGrader
from codeleaf.services.grading.application.strategies.queries import MongoQueryGrader, SqlQueryGrader
from codeleaf.services.grading.config import GradingConfig
from codeleaf.services.grading.domain.comparison import WhitespaceTolerantComparator
from codeleaf.services.grading.domain.disclosure import RevealPolicy
from codeleaf.services.grading.domain.verdicts import CaseVerdictPolicy, SubmissionVerdictPolicy
from codeleaf.services.grading.infrastructure.driver_merge import AppendDriverMerger, JavaDriverMerger


class Module(ServiceModule):
    name = "grading"
    provides = (Grader,)
    requires = (CodeExecutor,)
    optional = (MongoQueryEngine, SqlQueryEngine)

    def register(self, ctx: ServiceContext) -> None:
        ctx.container.provide(Grader, build_grader(
            ctx.container.resolve(CodeExecutor),
            mongo_engine=ctx.container.lazy(MongoQueryEngine),
            sql_engine=ctx.container.lazy(SqlQueryEngine),
            config=GradingConfig.from_env(ctx.env),
        ))


def build_grader(executor: CodeExecutor, *,
                 mongo_engine: Callable[[], MongoQueryEngine | None] = lambda: None,
                 sql_engine: Callable[[], SqlQueryEngine | None] = lambda: None,
                 config: GradingConfig | None = None) -> GradingService:
    """Composition root of the service: the only place implementations are chosen."""
    config = config or GradingConfig()
    comparator = WhitespaceTolerantComparator()
    mergers = DriverMergerRegistry(AppendDriverMerger(), {Language.JAVA: JavaDriverMerger()})
    runner = CodeRunner(executor, mergers)
    graders = QuestionGraderRegistry([
        McqGrader(),
        CodingGrader(runner, CaseVerdictPolicy(comparator), SubmissionVerdictPolicy(),
                     RevealPolicy(max_lines=config.reveal_lines, max_chars=config.reveal_chars),
                     detail_chars=config.detail_chars),
        MongoQueryGrader(mongo_engine, error_chars=config.detail_chars),
        SqlQueryGrader(sql_engine, error_chars=config.detail_chars),
    ])
    return GradingService(graders, runner, comparator)
