"""The exam use cases, bundled for the API layer and the start-up wiring (built once by ``module.py``)."""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.answer_keys import AnswerKeys
from codeleaf.services.exam.application.authoring import ExamAuthoring
from codeleaf.services.exam.application.catalog import HostedExams
from codeleaf.services.exam.application.dataset_queries import DatasetQueries
from codeleaf.services.exam.application.datasets import DatasetService
from codeleaf.services.exam.application.email_requests import ExamEmailRequests
from codeleaf.services.exam.application.grading import GradingJob
from codeleaf.services.exam.application.lifecycle import ExamLifecycle
from codeleaf.services.exam.application.moderation import Moderation
from codeleaf.services.exam.application.paper_editing import PaperEditor
from codeleaf.services.exam.application.participation import Participation
from codeleaf.services.exam.application.ports import SignatureVerifier
from codeleaf.services.exam.application.queries import ExamQueries
from codeleaf.services.exam.application.removal import ExamRemoval
from codeleaf.services.exam.application.results import ExamArchive, Leaderboard
from codeleaf.services.exam.application.roster import ParticipantListing
from codeleaf.services.exam.application.run_jobs import RunJobHandler
from codeleaf.services.exam.application.runs import Runs
from codeleaf.services.exam.application.submissions import Submissions
from codeleaf.services.exam.application.timer import TimerWebhook


@dataclass(frozen=True)
class ExamServices:
    # Exam set-up and lifecycle
    access: ExamAccess
    lifecycle: ExamLifecycle
    authoring: ExamAuthoring
    paper: PaperEditor
    removal: ExamRemoval
    queries: ExamQueries
    hosted: HostedExams
    # People
    participation: Participation
    roster: ParticipantListing
    moderation: Moderation
    # Datasets
    datasets: DatasetService
    answer_keys: AnswerKeys
    dataset_queries: DatasetQueries
    # Work during the exam
    submissions: Submissions
    runs: Runs
    # Results
    leaderboard: Leaderboard
    archive: ExamArchive
    emails: ExamEmailRequests
    # Background work and webhooks
    grading: GradingJob
    run_jobs: RunJobHandler
    timer_webhook: TimerWebhook
    signature_verifier: SignatureVerifier
