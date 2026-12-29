"""Builds every Mongo adapter of the exam service over its database (Factory).

Each collection is prepared (indexes) exactly once; the role adapters that
share a collection share its handle.
"""

from __future__ import annotations

from pymongo.database import Database

from codeleaf.services.exam.application.stores import ExamStores
from codeleaf.services.exam.infrastructure import mongo_exams, mongo_participants
from codeleaf.services.exam.infrastructure import mongo_room_data as tables
from codeleaf.services.exam.infrastructure.mongo_exam_catalog import MongoExamCatalog


def build_mongo_stores(db: Database) -> ExamStores:
    exams = mongo_exams.prepare_exams(db[tables.EXAMS])
    members = mongo_participants.prepare_participants(db[tables.PARTICIPANTS])
    return ExamStores(
        exams=mongo_exams.MongoExamReader(exams),
        transitions=mongo_exams.MongoExamTransitions(exams),
        editor=mongo_exams.MongoExamEditor(exams),
        dataset_links=mongo_exams.MongoDatasetLinks(exams),
        timers=mongo_exams.MongoTimerBookings(exams),
        settlements=mongo_exams.MongoSettlementBookings(exams),
        seats=mongo_exams.MongoSeatLedger(exams),
        catalog=MongoExamCatalog(exams),
        participants=mongo_participants.MongoParticipantLookup(members),
        participant_writes=mongo_participants.MongoParticipantStore(members),
        standings=mongo_participants.MongoStandingWriter(members),
        roster=mongo_participants.MongoRoomRoster(members),
        accounts=mongo_participants.MongoParticipantAccounts(members),
        submissions=tables.MongoSubmissionRepository(db[tables.SUBMISSIONS]),
        reveals=tables.MongoRevealBudgetRepository(db[tables.REVEAL_BUDGETS]),
        datasets=tables.MongoDatasetRepository(db[tables.DATASETS]),
        answer_keys=tables.MongoAnswerKeyRepository(db[tables.ANSWER_KEYS]),
        room_data=tables.MongoRoomDataStore(db),
    )
