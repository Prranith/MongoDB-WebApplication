"""Datasets, frozen answer keys, student queries, code runs, expected outputs and warmup."""

from __future__ import annotations

import json

from codeleaf.services.exam.tests.conftest import CODING, MCQ, ExamWorld

USERS = [{"name": "ann", "age": 30, "_id": {"$oid": "65a000000000000000000001"}}, {"name": "bob", "age": 20}]


def _dataset(world: ExamWorld, name: str = "Users", documents=None) -> str:
    response = world.mentor.post(world.url("/datasets"), json={"name": name, "documents": documents or USERS})
    assert response.status_code == 201, response.text
    return response.json()["datasetId"]


def _query_question(dataset_id: str, qid: str = "q4", kind: str = "mongo_query",
                    expected: str = "db.users.find()") -> dict:
    return {"id": qid, "type": kind, "text": "Find users", "marks": 3,
            "query": {"datasetIds": [dataset_id], "expectedQuery": expected}}


def test_dataset_upload_validation_and_limits(world: ExamWorld) -> None:
    world.create()
    did = _dataset(world)
    body = world.mentor.get(world.url()).json()["datasets"][0]
    assert body["collection"] == "users" and body["docCount"] == 2 and body["datasetId"] == did
    duplicate = world.mentor.post(world.url("/datasets"), json={"name": "users", "documents": USERS})
    assert duplicate.status_code == 409 and duplicate.json()["error"]["code"] == "DATASET_EXISTS"
    for bad in ({"name": "1abc", "documents": USERS}, {"name": "x", "documents": [{"$where": "1"}]},
                {"name": "y", "documents": [{"a.b": 1}]}, {"name": "z", "documents": [1, 2]}):
        assert world.mentor.post(world.url("/datasets"), json=bad).status_code == 422, bad
    assert world.client("intruder").post(world.url("/datasets"), json={"name": "q", "documents": []}).status_code == 403


def test_dataset_schema_is_for_the_mentor_and_live_participants(world: ExamWorld) -> None:
    world.create()
    did = _dataset(world)
    schema = world.mentor.get(world.url(f"/datasets/{did}/schema")).json()
    assert set(schema["fields"]) >= {"name", "age"} and len(schema["sample"]) == 2
    student, _ = world.join()
    assert student.get(world.url(f"/datasets/{did}/schema")).status_code == 409   # not live yet
    world.start()
    assert student.get(world.url(f"/datasets/{did}/schema")).status_code == 200
    assert world.client("guest").get(world.url(f"/datasets/{did}/schema")).status_code == 403
    assert world.mentor.get(world.url("/datasets/nope/schema")).json()["error"]["code"] == "DATASET_NOT_FOUND"


def test_dataset_in_use_cannot_be_deleted(world: ExamWorld) -> None:
    world.create()
    did = _dataset(world)
    world.paper(_query_question(did))
    refused = world.mentor.delete(world.url(f"/datasets/{did}"))
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "DATASET_IN_USE"
    world.paper(MCQ)
    assert world.mentor.delete(world.url(f"/datasets/{did}")).status_code == 204
    assert world.mentor.get(world.url()).json()["datasets"] == []


def test_saving_the_paper_freezes_answer_keys_and_only_the_mentor_sees_them(world: ExamWorld) -> None:
    world.create()
    did = _dataset(world)
    world.paper(_query_question(did))
    key = world.mentor.get(world.url("/questions/q4/answer-key")).json()
    assert key["count"] == 2 and key["query"] == "db.users.find()" and key["preview"][0]["name"] == "ann"
    world.start()
    student, _ = world.join()
    assert student.get(world.url("/questions/q4/answer-key")).status_code == 403
    view = json.dumps(student.get(world.url()).json())
    assert "expectedQuery" not in view and "db.users.find()" not in view


def test_changing_the_expected_query_refreezes_and_a_broken_one_is_refused(world: ExamWorld) -> None:
    world.create()
    did = _dataset(world)
    world.paper(_query_question(did))
    first = world.mentor.get(world.url("/questions/q4/answer-key")).json()["frozenAt"]
    world.clock.advance(5)
    world.paper(_query_question(did))                                              # unchanged: kept
    assert world.mentor.get(world.url("/questions/q4/answer-key")).json()["frozenAt"] == first
    broken = world.mentor.put(world.url("/questions"),
                              json={"questions": [_query_question(did, expected="db.nothing.find()")]})
    assert broken.status_code == 422 and broken.json()["error"]["details"]["questionId"] == "q4"
    refreeze = world.mentor.put(world.url("/questions/q4/answer-key"))
    assert refreeze.status_code == 200 and refreeze.json()["frozenAt"] != first


def test_too_large_expected_result_is_refused() -> None:
    world = ExamWorld()
    world.create()
    did = _dataset(world, documents=[{"n": i} for i in range(2001)])
    response = world.mentor.put(world.url("/questions"), json={"questions": [_query_question(did)]})
    assert response.status_code == 422


def test_query_questions_grade_against_the_frozen_key(world: ExamWorld) -> None:
    world.create()
    did = _dataset(world)
    world.paper(_query_question(did))
    world.start()
    student, _ = world.join()
    body = student.post(world.url("/submissions"), json={"questionId": "q4", "answer": {"query": "RIGHT"}}).json()
    assert body["score"] == 3 and body["correct"] is True
    question, _, _, datasets = world.grader.graded[-1]
    assert len(question.query.expected_documents) == 2
    assert datasets == {"users": [dict(d) for d in world.mongo.calls[0][1]["users"]]}


def test_student_queries_need_an_active_seat_in_a_live_exam(world: ExamWorld) -> None:
    world.create()
    did = _dataset(world)
    world.paper(_query_question(did), _query_question(did, "q5", "sql_query", "select * from users"))
    student, sid = world.join()
    early = student.post(world.url("/queries"), json={"query": "db.users.find()", "questionId": "q4"})
    assert early.status_code == 409
    mentor = world.mentor.post(world.url("/queries"), json={"query": "db.users.find()", "datasetIds": [did]})
    assert mentor.status_code == 200 and mentor.json()["count"] == 2
    world.start()
    ok = student.post(world.url("/queries"), json={"query": "db.users.find()", "questionId": "q4"}).json()
    assert ok["kind"] == "mongo_query" and ok["documents"][1]["name"] == "bob"
    sql = student.post(world.url("/queries"), json={"query": "select * from users", "questionId": "q5"}).json()
    assert sql["kind"] == "sql_query" and sql["columns"][:2] == ["name", "age"]
    failed = student.post(world.url("/queries"), json={"query": "db.other.find()", "datasetIds": [did]})
    assert failed.status_code == 400 and failed.json()["error"]["code"] == "QUERY_FAILED"
    assert world.client("guest").post(world.url("/queries"), json={"query": "db.users.find()",
                                                                   "datasetIds": [did]}).status_code == 403
    student.post(world.url(f"/participants/{sid}/finish"))
    done = student.post(world.url("/queries"), json={"query": "db.users.find()", "questionId": "q4"})
    assert done.status_code == 409


def test_missing_query_engine_is_a_503() -> None:
    world = ExamWorld(optional=False)
    world.create()
    did = _dataset(world)
    response = world.mentor.post(world.url("/queries"), json={"query": "db.users.find()", "datasetIds": [did]})
    assert response.status_code == 503


def test_sample_and_custom_runs(world: ExamWorld) -> None:
    world.live_exam(CODING)
    student, _ = world.join()
    samples = student.post(world.url("/runs"), json={"questionId": "q2", "language": "python", "code": "x"}).json()
    assert samples["mode"] == "samples" and samples["passed"] == 1 and samples["total"] == 1
    assert "SECRET" not in json.dumps(samples)
    custom = student.post(world.url("/runs"), json={"questionId": "q2", "language": "python", "code": "fail",
                                                     "mode": "custom", "stdins": ["7", "8"]}).json()
    assert [r["verdict"] for r in custom["results"]] == ["wrong_answer", "wrong_answer"]
    assert custom["results"][0]["expected"]["stdout"] == "out:7"
    crash = student.post(world.url("/runs"), json={"questionId": "q2", "language": "python", "code": "crash",
                                                    "mode": "custom", "stdin": "1"}).json()
    assert crash["results"][0]["verdict"] == "runtime_error"


def test_run_validation(world: ExamWorld) -> None:
    world.live_exam(MCQ, CODING)
    student, _ = world.join()
    cases = [{"questionId": "q1", "language": "python"}, {"questionId": "q2", "language": "java"},
             {"questionId": "q2", "language": "python", "mode": "custom"},
             {"questionId": "q2", "language": "python", "mode": "debug"},
             {"questionId": "q2", "language": "python", "mode": "custom", "stdins": ["1"] * 21}]
    for body in cases:
        assert student.post(world.url("/runs"), json=body).status_code == 422, body
    assert world.client("guest").post(world.url("/runs"), json=cases[0]).status_code == 403


def test_mentor_can_run_before_the_exam_starts(world: ExamWorld) -> None:
    world.create()
    world.paper(CODING)
    response = world.mentor.post(world.url("/runs"), json={"questionId": "q2", "language": "python", "code": "x"})
    assert response.status_code == 200 and response.json()["passed"] == 1


def test_expected_outputs_are_mentor_only(world: ExamWorld) -> None:
    world.live_exam(CODING)
    body = {"language": "python", "editorialCode": "print(input())", "inputs": ["1", "2"]}
    outputs = world.mentor.post(world.url("/test-case-outputs"), json=body).json()
    assert outputs["allOk"] is True and [o["stdout"] for o in outputs["outputs"]] == ["out:1", "out:2"]
    student, _ = world.join()
    assert student.post(world.url("/test-case-outputs"), json=body).status_code == 403
    assert world.mentor.post(world.url("/test-case-outputs"), json={**body, "inputs": []}).status_code == 422


def test_queued_runs_return_202(world: ExamWorld) -> None:
    world.live_exam(CODING)
    student, _ = world.join()
    world.jobs.hold = True
    response = student.post(world.url("/runs"), json={"questionId": "q2", "language": "python", "code": "x"})
    assert response.status_code == 202 and response.json()["job"]["state"] == "queued"


def test_warmup_prewarms_the_paper_languages(world: ExamWorld) -> None:
    world.live_exam(MCQ, CODING)
    student, _ = world.join()
    assert student.post(world.url("/warmup")).json() == {"languages": ["python"], "ready": ["python"]}
    assert world.executor.prewarmed[-1][0].value == "python"
    assert world.client("guest").post(world.url("/warmup")).status_code == 403
