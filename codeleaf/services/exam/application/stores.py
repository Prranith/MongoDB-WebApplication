"""Every persistence role of the exam service, bundled for the composition root.

Only ``module.py`` holds this bundle: it hands each use case the individual
roles (ports) it needs, never the bundle itself, so no use case can reach a
store it does not use. Several fields may be played by adapters over the same
collection (the exam document serves eight roles).
"""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.services.exam.application.ports import (
    AnswerKeyRepository,
    DatasetLinks,
    DatasetRepository,
    ExamCatalog,
    ExamEditor,
    ExamReader,
    ExamTransitions,
    ParticipantAccounts,
    ParticipantLookup,
    ParticipantStore,
    RevealBudgetRepository,
    RoomDataStore,
    RoomRoster,
    SeatLedger,
    SettlementBookings,
    StandingWriter,
    SubmissionRepository,
    TimerBookings,
)


@dataclass(frozen=True)
class ExamStores:
    # The exam document
    exams: ExamReader
    transitions: ExamTransitions
    editor: ExamEditor
    dataset_links: DatasetLinks
    timers: TimerBookings
    settlements: SettlementBookings
    seats: SeatLedger
    catalog: ExamCatalog
    # Participants
    participants: ParticipantLookup
    participant_writes: ParticipantStore
    standings: StandingWriter
    roster: RoomRoster
    accounts: ParticipantAccounts
    # Per-room child collections
    submissions: SubmissionRepository
    reveals: RevealBudgetRepository
    datasets: DatasetRepository
    answer_keys: AnswerKeyRepository
    room_data: RoomDataStore
