import sys
import json
import time
import uuid
import mongomock
import traceback
from pathlib import Path
from bson import json_util

ROOT = Path(__file__).parent.parent.parent
sys.path.insert(0, str(ROOT))

from core.web_executor import execute as web_execute
from services.shared.redis_client import (
    redis_cmd, redis_one, get_kick_reason
)
from services.compiler.compiler_service import CompilerService

class SubmissionService:
    @classmethod
    def _normalize_value(cls, val):
        """Recursively normalize values, handling floats, ints, dates, and nested containers."""
        if isinstance(val, dict):
            return {
                k: cls._normalize_value(v) for k, v in val.items()
                if k != "_id" and not (isinstance(k, str) and k.startswith("$"))
            }
        elif isinstance(val, list):
            return [cls._normalize_value(v) for v in val]
        elif isinstance(val, float):
            if val.is_integer():
                return int(val)
            return round(val, 6)
        return val

    @classmethod
    def _normalize_doc(cls, doc: dict) -> dict:
        """Strip _id and normalize types/numbers for comparison."""
        if not isinstance(doc, dict):
            return doc
        return cls._normalize_value(doc)

    @classmethod
    def _sort_key(cls, doc) -> str:
        """Deterministic sort key for a document."""
        if not isinstance(doc, dict):
            return str(doc)
        for v in doc.values():
            if isinstance(v, str):
                return v
        return json.dumps(doc, sort_keys=True, default=str)

    @classmethod
    def grade_query_answer(cls, student_output: list, frozen_answer: list) -> dict:
        """
        Server-side grading: order-insensitive document-level equality.
        Returns { match: bool, score: int }
        """
        if not isinstance(student_output, list) or not isinstance(frozen_answer, list):
            return {"match": False, "score": 0}
        if len(student_output) != len(frozen_answer):
            return {"match": False, "score": 0}
        try:
            norm_student = sorted([cls._normalize_doc(d) for d in student_output], key=cls._sort_key)
            norm_answer = sorted([cls._normalize_doc(d) for d in frozen_answer], key=cls._sort_key)
            match = json.dumps(norm_student, sort_keys=True, default=str) == \
                    json.dumps(norm_answer, sort_keys=True, default=str)
            return {"match": match, "score": 1 if match else 0}
        except Exception:
            return {"match": False, "score": 0}

    @classmethod
    def grade_sql_answer(cls, student_result, frozen_result):
        """Compare SQL result columns and normalized row values deterministically."""
        if not isinstance(student_result, dict) or not isinstance(frozen_result, dict):
            return {"match": False, "score": 0}
        columns_match = [str(c).lower() for c in student_result.get("columns", [])] == [str(c).lower() for c in frozen_result.get("columns", [])]
        rows_match = cls.grade_query_answer(student_result.get("rows", []), frozen_result.get("rows", []))["match"]
        return {"match": columns_match and rows_match, "score": 1 if columns_match and rows_match else 0}

    @staticmethod
    def execute_room_query(room_id: str, dataset_ids, query: str, max_results: int = 100000):
        """Load room datasets and execute the query directly in this API process."""
        return SubmissionService._execute_room_query(room_id, dataset_ids, query, max_results)

    @staticmethod
    def _execute_room_query(room_id: str, dataset_ids, query: str, max_results: int = 100000):
        """Unqueued MongoDB execution implementation."""
        import json as _json
        from bson import json_util

        try:
            if not isinstance(dataset_ids, list):
                if dataset_ids:
                    dataset_ids = [dataset_ids]
                else:
                    dataset_ids = []

            # Build temp mongomock DB
            temp_client = mongomock.MongoClient()
            temp_db = temp_client["exam_db"]

            # Batch HMGET for all dataset docs and metadata to optimize DB roundtrips
            hmget_fields = []
            for d_id in dataset_ids:
                if d_id:
                    hmget_fields.extend([f"dataset_docs:{d_id}", f"dataset_meta:{d_id}"])
            
            raw_data = []
            if hmget_fields:
                raw_data = redis_one(["HMGET", f"room:{room_id}"] + hmget_fields) or []

            loaded_count = 0
            idx = 0
            for d_id in dataset_ids:
                if not d_id:
                    continue
                docs_json = raw_data[idx] if idx < len(raw_data) else None
                meta_json = raw_data[idx+1] if idx+1 < len(raw_data) else None
                idx += 2

                if not docs_json:
                    continue
                try:
                    docs = json.loads(docs_json)
                except Exception:
                    continue

                meta = {}
                if meta_json:
                    try:
                        meta = json.loads(meta_json)
                    except Exception:
                        pass
                raw_name = meta.get("name", "")
                raw_coll = meta.get("collection", "")

                names_to_register = set()
                if raw_name:
                    names_to_register.add(raw_name)
                    names_to_register.add(raw_name.lower())
                    names_to_register.add("".join(c for c in raw_name.lower() if c.isalnum() or c == "_"))
                if raw_coll:
                    names_to_register.add(raw_coll)
                    names_to_register.add(raw_coll.lower())
                names_to_register.add(d_id)

                if docs:
                    for coll in names_to_register:
                        if coll:
                            try:
                                parsed_docs = json_util.loads(_json.dumps(docs))
                                for d in parsed_docs:
                                    if isinstance(d, dict):
                                        d.pop("_id", None)
                                if parsed_docs:
                                    temp_db[coll].insert_many(parsed_docs)
                            except Exception:
                                pass
                    loaded_count += 1

            if loaded_count == 0:
                return {"status": "error", "error": "No datasets found/loaded in room"}

            result = web_execute(query, max_results=max_results, db=temp_db)
            res_dict = result.to_dict()
            res_dict["results"] = res_dict.get("data") if res_dict.get("data") is not None else []
            return res_dict
        except Exception as e:
            return {"status": "error", "error": f"Execution error: {str(e)}", "traceback": traceback.format_exc()}

    @staticmethod
    def check_submittable(room_id: str, student_id: str, question_id: str) -> dict:
        """Cheap checks done before a submission is queued; returns the stored question.

        Raises the same errors as ``submit_answer``: KeyError (room or question
        missing), ValueError (exam not live) and PermissionError (removed).
        """
        raw = redis_one(["HMGET", f"room:{room_id}", "status", "questions"])
        if not raw or all(v is None for v in raw):
            raise KeyError("Room not found")
        if raw[0] != "live":
            raise ValueError("Exam is not live")
        try:
            question = next((q for q in json.loads(raw[1] or "[]") if q.get("id") == question_id), None)
        except Exception:
            question = None
        if question is None:
            raise KeyError("Question not found")
        reason = get_kick_reason(room_id, student_id)
        if reason is not None:
            raise PermissionError(f"kicked:{reason or 'Removed by Mentor'}")
        return question

    @classmethod
    def submit_answer(cls, room_id: str, student_id: str, question_id: str, q_type: str, marks: int, body: dict, queued: bool = False) -> dict:
        """Grade and store one answer.

        ``queued`` is set by the grading queue: the exam was live when the
        submission was accepted, so it is graded even if the exam has ended
        while it waited.
        """
        fields = [
            "status", "questions",
            f"q_answer:{question_id}", f"submissions:{student_id}",
            "revealHiddenFailures",
        ]
        raw = redis_one(["HMGET", f"room:{room_id}"] + fields)
        if not raw or all(v is None for v in raw):
            raise KeyError("Room not found")

        status = raw[0]
        questions_json = raw[1]
        frozen_json = raw[2]
        subs_json = raw[3]

        # Validate room is live (a queued submission was checked when accepted)
        if status != "live" and not queued:
            raise ValueError("Exam is not live")

        # The question's own type decides how an answer is stored and graded;
        # a client-supplied type must not be able to rewrite another kind of
        # record (for example, an autosave that would wipe a coding result).
        try:
            stored = next((q for q in json.loads(questions_json or "[]") if q.get("id") == question_id), None)
        except Exception:
            stored = None
        if stored is None:
            raise KeyError("Question not found")
        q_type = str(stored.get("type") or q_type)

        # Validate student is not kicked
        reason = get_kick_reason(room_id, student_id)
        if reason is not None:
            raise PermissionError(f"kicked:{reason or 'Removed by Mentor'}")

        score = 0
        now = int(time.time())
        passed_count = 0
        total_count = 0
        all_passed = False

        # Fetch previous submission early to support auto-save or delta calculations
        submissions = json.loads(subs_json) if subs_json else {}
        prev_submission_json = submissions.get(question_id)
        prev_score = 0
        prev_sub = {}
        if prev_submission_json:
            try:
                prev_sub = json.loads(prev_submission_json) if isinstance(prev_submission_json, str) else prev_submission_json
                prev_score = prev_sub.get("score", 0)
            except Exception:
                pass

        is_auto_save = body.get("isAutoSave", False) in [True, "true", "True", 1, "1"]
        if is_auto_save:
            if q_type == "mcq":
                is_multi = False
                if questions_json:
                    try:
                        questions = json.loads(questions_json)
                        for q in questions:
                          if q.get("id") == question_id:
                              is_multi = q.get("isMultiSelect", False) in [True, "true", "True", 1, "1"]
                              break
                    except Exception:
                        pass
                if is_multi:
                    student_choices = []
                    for x in body.get("selectedOptions", []):
                        try:
                            student_choices.append(int(x))
                        except Exception:
                            pass
                    submission = json.dumps({
                        "type": "mcq",
                        "selectedOptions": student_choices,
                        "score": prev_score,
                        "isAutoSave": True,
                        "submittedAt": now,
                    })
                else:
                    student_choice = None
                    if body.get("selectedOption") is not None:
                        try:
                            student_choice = int(body.get("selectedOption"))
                        except Exception:
                            pass
                    submission = json.dumps({
                        "type": "mcq",
                        "selectedOption": student_choice,
                        "score": prev_score,
                        "isAutoSave": True,
                        "submittedAt": now,
                    })
            elif q_type == "coding":
                code = body.get("code", "")
                language = body.get("language", "python")
                submission = json.dumps({
                    "type": "coding",
                    "code": code,
                    "language": language,
                    "score": prev_score,
                    "allPassed": prev_sub.get("allPassed", False),
                    "passedCount": prev_sub.get("passedCount", 0),
                    "totalCount": prev_sub.get("totalCount", 0),
                    "hiddenReveals": prev_sub.get("hiddenReveals", 0),
                    "isAutoSave": True,
                    "submittedAt": now,
                })
            else:  # query
                query = body.get("query", "")
                submission = json.dumps({
                    "type": "query",
                    "query": query,
                    "score": prev_score,
                    "isAutoSave": True,
                    "submittedAt": now,
                })

            submissions[question_id] = submission
            pipeline = [
                ["HSET", f"room:{room_id}", f"submissions:{student_id}", json.dumps(submissions)],
                ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
            ]
            redis_cmd(pipeline)

            return {
                "score": prev_score,
                "maxMarks": marks,
                "autoSaved": True
            }

        # Run-only grading for the student console. This deliberately reuses
        # the final-query grader without persisting a submission or changing
        # the student's score.
        is_dry_run = body.get("dryRun", False) in [True, "true", "True", 1, "1"]
        if is_dry_run and q_type in ("query", "sql"):
            query = body.get("query", "").strip()
            dataset_ids = body.get("datasetIds", []) or ([body.get("datasetId")] if body.get("datasetId") else [])
            if q_type == "sql":
                from services.sql.sql_service import SqlService
                student_result = SqlService.execute_room_query(room_id, dataset_ids, query, limit=100000) if query and dataset_ids else {"columns": [], "rows": []}
                try:
                    frozen_result = json.loads(frozen_json) if frozen_json else {}
                except Exception:
                    frozen_result = {}
                correct = cls.grade_sql_answer(student_result, frozen_result).get("match", False)
            else:
                student_result = cls.execute_room_query(room_id, dataset_ids, query, max_results=100000) if query and dataset_ids else {"results": []}
                student_output = student_result.get("results", []) if student_result.get("status") == "ok" else []
                try:
                    frozen_answer = json.loads(frozen_json) if frozen_json else []
                except Exception:
                    frozen_answer = []
                correct = cls.grade_query_answer(student_output, frozen_answer).get("match", False)
            return {"score": marks if correct else 0, "maxMarks": marks, "correct": correct, "dryRun": True}

        if q_type == "mcq":
            is_multi = False
            correct_options = []
            correct_option = ""
            partial_grading = False

            if questions_json:
                try:
                    questions = json.loads(questions_json)
                    for q in questions:
                        if q.get("id") == question_id:
                            is_multi = q.get("isMultiSelect", False) in [True, "true", "True", 1, "1"]
                            correct_options = q.get("correctOptions", [])
                            correct_option = q.get("correctOption", "")
                            partial_grading = q.get("partialGrading") in [True, "true", "True", 1, "1"]
                            try:
                                marks = int(q.get("marks", marks))
                            except Exception:
                                pass
                            break
                except Exception:
                    pass

            if is_multi:
                student_choices = []
                for x in body.get("selectedOptions", []):
                    try:
                        student_choices.append(int(x))
                    except Exception:
                        pass
                        
                correct_choices = []
                for x in correct_options:
                    try:
                        correct_choices.append(int(x))
                    except Exception:
                        pass
                
                if not correct_choices and correct_option != "":
                    try:
                        correct_choices = [int(correct_option)]
                    except Exception:
                        pass

                if correct_choices and set(student_choices) == set(correct_choices):
                    score = marks
                elif partial_grading and correct_choices and student_choices:
                    incorrect = set(student_choices) - set(correct_choices)
                    if incorrect:
                        score = 0
                    else:
                        score = float(marks) * (len(student_choices) / len(correct_choices))
                        score = round(score, 2)
                else:
                    score = 0

                submission = json.dumps({
                    "type": "mcq",
                    "selectedOptions": student_choices,
                    "score": score,
                    "isAutoSave": False,
                    "submittedAt": now,
                })
            else:
                raw_selected = body.get("selectedOption")
                student_choice = str(raw_selected).strip() if raw_selected is not None else ""
                correct_choice = str(correct_option).strip() if correct_option is not None else ""
                score = marks if student_choice != "" and student_choice == correct_choice else 0
                submission = json.dumps({
                    "type": "mcq",
                    "selectedOption": raw_selected,
                    "score": score,
                    "isAutoSave": False,
                    "submittedAt": now,
                })

        elif q_type == "coding":
            submitted_code = body.get("code", "")
            code = submitted_code
            language = body.get("language", "python")

            test_cases = []
            template_type = "scratch"
            driver_code = ""
            if questions_json:
                try:
                    questions = json.loads(questions_json)
                    for q in questions:
                        if q.get("id") == question_id:
                            test_cases = q.get("testCases", [])
                            template_type = q.get("templateType", "scratch")
                            driver_code = q.get("templates", {}).get(language, {}).get("driverCode", "")
                            break
                except Exception:
                    pass

            if template_type == "solve_function" and driver_code:
                code = CompilerService.merge_driver_code(language, code, driver_code)

            # Grading always executes on the server, in the built-in runtime. Browser-supplied transcripts are ignored:
            # accepting them would let a student submit fabricated output.
            passed_count = 0
            total_count = len(test_cases)
            execution_origin = "server"
            from services.compiler import progress

            grading_started = time.time()
            with progress.span(0, 96, "Grading"):
                case_results = CompilerService.execute_batch(
                    language, code, [tc.get("input", "") for tc in test_cases]
                ) if test_cases else []
            progress.report(97, "Comparing output with the expected answers", f"{len(test_cases)} test case{'s' if len(test_cases) != 1 else ''}", "grade")
            # The reveal budget is reserved atomically (concurrent Submits cannot
            # all see "0 used") and refunded when no failed hidden case used it.
            counter = f"hiddenReveals:{student_id}:{question_id}"
            reveals_used = int(prev_sub.get("hiddenReveals", 0) or 0) if isinstance(prev_sub, dict) else 0
            reveal = None
            if str(raw[4] or "") == "1" and test_cases:
                reserved = (redis_cmd([["HINCRBY", f"room:{room_id}", counter, "1"]]) or [None])[0]
                if reserved is not None and reserved <= cls.MAX_HIDDEN_REVEALS:
                    reveal = {"left": 1}
                    reveals_used = reserved
                elif reserved is not None:
                    redis_cmd([["HINCRBY", f"room:{room_id}", counter, "-1"]])
            graded = cls._case_entries(language, test_cases, case_results, reveal) if test_cases else {"cases": [], "passed": 0, "total": 0, "verdict": "", "error": ""}
            if reveal and reveal["left"] == 1:   # nothing was revealed: give the reservation back
                redis_cmd([["HINCRBY", f"room:{room_id}", counter, "-1"]])
                reveals_used -= 1
            passed_count = graded["passed"]
            grading_ms = int((time.time() - grading_started) * 1000)

            all_passed = (passed_count == total_count) if total_count > 0 else True
            if total_count > 0:
                score = round((float(marks) / total_count) * passed_count, 2)
            else:
                score = marks

            submission = json.dumps({
                "type": "coding",
                "code": submitted_code,
                "language": language,
                "score": score,
                "allPassed": all_passed,
                "passedCount": passed_count,
                "totalCount": total_count,
                "executionOrigin": execution_origin,
                "hiddenReveals": reveals_used,
                "isAutoSave": False,
                "submittedAt": now,
            })

        elif q_type == "sql":
            from services.sql.sql_service import SqlService
            query = body.get("query", "").strip()
            dataset_ids = body.get("datasetIds", []) or ([body.get("datasetId")] if body.get("datasetId") else [])
            student_result = body.get("studentResult") or {"columns": [], "rows": []}
            if query and dataset_ids:
                student_result = SqlService.execute_room_query(room_id, dataset_ids, query, limit=10000)
            frozen_result = {}
            if frozen_json:
                try: frozen_result = json.loads(frozen_json)
                except Exception: pass
            grade = cls.grade_sql_answer(student_result, frozen_result)
            score = marks if grade["match"] else 0
            submission = json.dumps({"type": "sql", "query": query, "score": score, "isAutoSave": False, "submittedAt": now})

        else:  # query question
            query = body.get("query", "").strip()
            dataset_ids = body.get("datasetIds", [])
            if not dataset_ids and body.get("datasetId"):
                dataset_ids = [body.get("datasetId")]
            student_output = body.get("studentOutput", [])

            # Run student query server-side for grading
            if query and dataset_ids:
                result = cls.execute_room_query(room_id, dataset_ids, query, max_results=100000)
                if result.get("status") == "ok":
                    student_output = result.get("results", [])

            # Fetch frozen answer
            frozen_answer = []
            if frozen_json:
                try:
                    frozen_answer = json.loads(frozen_json)
                except Exception:
                    pass

            grade = cls.grade_query_answer(student_output, frozen_answer)
            score = marks if grade["match"] else 0

            submission = json.dumps({
                "type": "query",
                "query": query,
                "score": score,
                "isAutoSave": False,
                "submittedAt": now,
            })

        score_delta = score - prev_score

        # Calculate total student score across all their submissions directly
        submissions[question_id] = submission
        total_student_score = 0
        for sub_item in submissions.values():
            try:
                sub_parsed = json.loads(sub_item) if isinstance(sub_item, str) else sub_item
                total_student_score += sub_parsed.get("score", 0)
            except Exception:
                pass

        score_val_str = str(int(total_student_score) if isinstance(total_student_score, (int, float)) and float(total_student_score).is_integer() else total_student_score)

        pipeline = [
            ["HSET", f"room:{room_id}", f"submissions:{student_id}", json.dumps(submissions), f"score:{student_id}", score_val_str],
            ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
        ]
        redis_cmd(pipeline)

        ret_data = {
            "score": score,
            "maxMarks": marks,
        }
        if q_type == "coding":
            ret_data["correct"] = all_passed
            ret_data["passedCount"] = passed_count
            ret_data["totalCount"] = total_count
            ret_data["executionOrigin"] = execution_origin
            # Sample cases in full, hidden cases as verdicts only.
            ret_data.update({
                "cases": graded["cases"], "verdict": graded["verdict"] or ("Accepted" if all_passed else ""),
                "error": graded["error"], "runtimeMs": grading_ms,
            })
        else:
            ret_data["correct"] = score > 0

        return ret_data

    @staticmethod
    def get_expected_preview(room_id: str, question_id: str) -> dict:
        frozen_json = redis_one(["HGET", f"room:{room_id}", f"q_answer:{question_id}"])
        if not frozen_json:
            raise KeyError("No frozen answer found")
        try:
            docs = json.loads(frozen_json)
        except Exception:
            raise ValueError("Failed to parse frozen answer")

        if isinstance(docs, dict) and "rows" in docs:
            return {"docCount": len(docs.get("rows", [])), "preview": docs.get("rows", [])[:5], "columns": docs.get("columns", [])}
        return {"docCount": len(docs), "preview": docs[:5]}

    @classmethod
    def freeze_answer(cls, room_id: str, mentor_id: str, question_id: str, dataset_ids: list, query: str, query_type="query", result=None) -> dict:
        raw_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
        if not raw_mentor or raw_mentor != mentor_id:
            raise PermissionError("Unauthorized")

        if result is None:
            result = cls.execute_room_query(room_id, dataset_ids, query, max_results=100000)
        if result.get("status") == "error":
            raise ValueError(result.get("error", "Query execution failed"))

        if query_type == "sql":
            stored_answer = {"columns": result.get("columns", []), "rows": result.get("rows", [])[:2000]}
            doc_count = len(result.get("rows", []))
            preview = stored_answer["rows"][:3]
        else:
            docs = result.get("results", [])
            stored_answer = docs[:2000]
            doc_count = len(docs)
            preview = docs[:3]

        redis_cmd([
            ["HSET", f"room:{room_id}", f"q_answer:{question_id}", json.dumps(stored_answer)],
            ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
        ])

        return {
            "questionId": question_id,
            "docCount": doc_count,
            "preview": preview
        }

    @staticmethod
    def finish_exam(room_id: str, student_id: str) -> bool:
        p_val = redis_one(["HGET", f"room:{room_id}", f"participant:{student_id}"])
        if not p_val:
            raise KeyError("Student not found")
        try:
            p = json.loads(p_val) if isinstance(p_val, str) else p_val
        except Exception:
            p = {}

        p["finished"] = True
        p["finishedAt"] = int(time.time())

        from services.shared.redis_client import update_participant_if_not_finished
        state = update_participant_if_not_finished(room_id, student_id, p)
        if state == "missing":
            raise KeyError("Student not found")
        return True

    @staticmethod
    def upload_dataset(room_id: str, mentor_id: str, name: str, docs: list) -> dict:
        raw_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
        if not raw_mentor or raw_mentor != mentor_id:
            raise PermissionError("Unauthorized")

        dataset_id = str(uuid.uuid4())[:8]
        safe_name = "".join(c for c in name.lower() if c.isalnum() or c == "_")
        collection_name = safe_name

        datasets_json = redis_one(["HGET", f"room:{room_id}", "datasets"])
        datasets_dict = json.loads(datasets_json) if datasets_json else {}
        datasets_dict[dataset_id] = {
            "name": name,
            "collection": collection_name,
            "docCount": len(docs)
        }

        pipeline = [
            ["HSET", f"room:{room_id}",
             f"dataset_meta:{dataset_id}", json.dumps({"name": name, "collection": collection_name, "docCount": len(docs)}),
             f"dataset_docs:{dataset_id}", json.dumps(docs),
             "datasets", json.dumps(datasets_dict)],
            ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
        ]
        redis_cmd(pipeline)

        return {
            "datasetId": dataset_id,
            "name": name,
            "collection": collection_name,
            "docCount": len(docs)
        }

    @staticmethod
    def delete_dataset(room_id: str, mentor_id: str, dataset_id: str) -> bool:
        raw_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
        if not raw_mentor or raw_mentor != mentor_id:
            raise PermissionError("Unauthorized")

        datasets_json = redis_one(["HGET", f"room:{room_id}", "datasets"])
        datasets_dict = json.loads(datasets_json) if datasets_json else {}
        datasets_dict.pop(dataset_id, None)

        redis_cmd([
            ["HDEL", f"room:{room_id}", f"dataset_meta:{dataset_id}", f"dataset_docs:{dataset_id}"],
            ["HSET", f"room:{room_id}", "datasets", json.dumps(datasets_dict)],
            ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)]
        ])
        return True

    @staticmethod
    def get_dataset_schema(room_id: str, dataset_id: str) -> dict:
        docs_json = redis_one(["HGET", f"room:{room_id}", f"dataset_docs:{dataset_id}"])
        if not docs_json:
            raise KeyError("Dataset not found")

        try:
            docs = json.loads(docs_json)
        except Exception:
            raise ValueError("Parse error")

        schema = {}
        sample = docs[:50]
        for doc in sample:
            if isinstance(doc, dict):
                for k, v in doc.items():
                    if k not in schema:
                        schema[k] = type(v).__name__

        meta_json = redis_one(["HGET", f"room:{room_id}", f"dataset_meta:{dataset_id}"])
        meta = json.loads(meta_json) if meta_json else {}

        return {
            "schema": schema,
            "collection": meta.get("collection", ""),
            "docCount": len(docs),
            "sampleDocs": docs[:5]
        }

    # ── Test-case comparison (shared by Run and Submit) ─────────────────────
    RUN_DETAIL_LIMIT = 10000  # characters of input/output shown per sample case

    @staticmethod
    def _exit_code(run_res: dict) -> int:
        try:
            return int(run_res.get("code", 0))
        except (ValueError, TypeError):
            return 0

    @classmethod
    def _case_matches(cls, run_res: dict, expected: str) -> bool:
        """Line-by-line match (trimmed, blank lines ignored) and a clean exit."""
        actual = run_res.get("stdout", "") or ""
        if run_res.get("stderr"):
            actual += "\n" + run_res.get("stderr")
        actual_lines = [line.strip() for line in actual.strip().splitlines() if line.strip()]
        expected_lines = [line.strip() for line in str(expected or "").strip().splitlines() if line.strip()]
        return actual_lines == expected_lines and cls._exit_code(run_res) == 0

    @classmethod
    def _case_verdict(cls, run_res: dict, expected: str) -> str:
        if cls._case_matches(run_res, expected):
            return "Accepted"
        if cls._exit_code(run_res) != 0:
            text = f"{run_res.get('stderr', '')} {run_res.get('output', '')}".lower()
            if "time limit" in text or "timed out" in text or "timeout" in text:
                return "Time Limit Exceeded"
            return "Runtime Error"
        return "Wrong Answer"

    COMPILED_LANGUAGES = frozenset({"c", "cpp", "c++", "java"})

    @classmethod
    def _compile_failed(cls, language: str, runs: list) -> bool:
        """True when every run failed with the same compiler error (compiled languages only)."""
        if str(language or "").lower() not in cls.COMPILED_LANGUAGES or not runs:
            return False
        errors = set()
        for run in runs:
            if cls._exit_code(run) == 0 or str(run.get("stdout", "") or "").strip():
                return False
            errors.add(str(run.get("stderr", "") or "").strip())
        text = next(iter(errors)).lower() if len(errors) == 1 else ""
        return "error:" in text and "exception in thread" not in text

    # With the room setting revealHiddenFailures on, Submit shows the expected
    # and the student's output (never the input) of the FIRST failed hidden
    # case, clipped, at most this many times per question.
    MAX_HIDDEN_REVEALS = 3
    REVEAL_CHARS = 200
    REVEAL_LINES = 5

    @classmethod
    def _clip(cls, value) -> tuple:
        text = str(value or "")
        kept = "\n".join(text.splitlines()[:cls.REVEAL_LINES])[:cls.REVEAL_CHARS]
        return kept, len(kept) < len(text.rstrip("\n"))

    @classmethod
    def _case_entries(cls, language: str, cases: list, runs: list, reveal: dict | None = None) -> dict:
        """Per-case results shared by Run and Submit.

        Sample cases carry their input, expected output and the student's
        output; hidden cases carry only a label and a verdict, so hidden data
        never leaves the server. The one exception is ``reveal`` (Submit with
        the room setting on): ``{"left": n}`` lets the first ``n`` failed
        hidden cases carry a clipped ``detail`` (expected and student output).
        """
        limit = cls.RUN_DETAIL_LIMIT
        normalized = [cls._normalize_run(run) for run in runs]
        compile_failed = cls._compile_failed(language, normalized)
        entries, sample_no, hidden_no = [], 0, 0
        for tc, run in zip(cases, normalized):
            verdict = "Compilation Error" if compile_failed else cls._case_verdict(run, tc.get("expectedOutput", ""))
            entry = {"verdict": verdict, "passed": verdict == "Accepted"}
            if tc.get("isSample"):
                sample_no += 1
                entry.update({
                    "kind": "sample", "label": f"Case {sample_no}",
                    "input": str(tc.get("input", ""))[:limit],
                    "expected": str(tc.get("expectedOutput", ""))[:limit],
                    "stdout": str(run.get("stdout", ""))[:limit],
                    "stderr": str(run.get("stderr", ""))[:limit],
                })
            else:
                hidden_no += 1
                entry.update({"kind": "hidden", "label": f"Hidden case {hidden_no}"})
                if reveal and reveal.get("left", 0) > 0 and verdict == "Wrong Answer":
                    reveal["left"] -= 1
                    expected, expected_cut = cls._clip(tc.get("expectedOutput", ""))
                    out = str(run.get("stdout", ""))
                    given = str(tc.get("input", ""))
                    # A program that merely echoes the test input must not turn
                    # the reveal into a way to read it.
                    if given.strip() and (given.strip() in out or any(ln.strip() and ln.strip() in out for ln in given.splitlines())):
                        shown, shown_cut = "(output not shown: it repeats the test input)", False
                    else:
                        shown, shown_cut = cls._clip(out)
                    entry["detail"] = {"expected": expected, "stdout": shown, "truncated": expected_cut or shown_cut}
            entries.append(entry)
        passed = sum(1 for entry in entries if entry["passed"])
        failing = next((entry["verdict"] for entry in entries if not entry["passed"]), "")
        # One shared error (typically a compile error) is shown once, so it is
        # visible even when every failing case is hidden. It is only shown when the
        # SAME error came from every case and at least one case is a visible
        # sample: an error that differs per input could quote hidden data.
        errors = {run["stderr"].strip() for run in normalized}
        has_sample = any(tc.get("isSample") for tc in cases)
        shared_error = next(iter(errors))[:limit] if passed == 0 and len(errors) == 1 and has_sample else ""
        return {
            "cases": entries, "passed": passed, "total": len(entries),
            "verdict": "Accepted" if entries and not failing else (failing or ""),
            "error": shared_error,
        }

    @classmethod
    def run_sample_cases(cls, room_id: str, question_id: str, language: str, code: str) -> dict:
        """Run (temporary, not graded): the student's code against the sample cases only.

        Hidden cases are not executed and not mentioned, and nothing is stored.
        A question without sample cases just runs the program once so its
        output can be shown.
        """
        from services.compiler import progress

        questions_json = redis_one(["HGET", f"room:{room_id}", "questions"])
        question = None
        try:
            question = next((q for q in json.loads(questions_json or "[]") if q.get("id") == question_id), None)
        except (TypeError, ValueError):
            question = None
        if not question or question.get("type") != "coding":
            raise KeyError("Question not found")
        samples = [tc for tc in (question.get("testCases") or []) if tc.get("isSample")]
        if question.get("templateType") == "solve_function":
            driver = (question.get("templates") or {}).get(language, {}).get("driverCode", "")
            if driver:
                code = CompilerService.merge_driver_code(language, code, driver)

        started = time.time()
        with progress.span(0, 96, "Sample cases"):
            runs = CompilerService.execute_batch(language, code, [tc.get("input", "") for tc in samples] or [""])
        runtime_ms = int((time.time() - started) * 1000)
        if not samples:
            plain = cls._normalize_run(runs[0]) if runs else {"stdout": "", "stderr": "Execution returned no result", "code": 1, "output": ""}
            return {"graded": False, "passed": 0, "total": 0, "runtimeMs": runtime_ms, "cases": [], "error": "", "plain": plain}
        result = cls._case_entries(language, samples, runs)
        progress.report(98, "Checking outputs", f"{result['passed']}/{result['total']} sample cases match", "grade")
        result.pop("verdict", None)  # a sample run is not a grade
        return {"graded": False, "runtimeMs": runtime_ms, **result}

    @staticmethod
    def run_code(room_id: str, question_id: str, language: str, code: str, stdins) -> list:
        if question_id:
            questions_json = redis_one(["HGET", f"room:{room_id}", "questions"])
            if questions_json:
                try:
                    questions = json.loads(questions_json)
                    for q in questions:
                        if q.get("id") == question_id:
                            if q.get("templateType") == "solve_function":
                                driver = q.get("templates", {}).get(language, {}).get("driverCode", "")
                                if driver:
                                    code = CompilerService.merge_driver_code(language, code, driver)
                            break
                except Exception:
                    pass

        inputs = list(stdins) if isinstance(stdins, list) else [stdins or ""]
        if not inputs:
            return []
        # One compilation serves every sample input.
        return [
            SubmissionService._normalize_run(res)
            for res in CompilerService.execute_batch(language, code, inputs)
        ]

    @staticmethod
    def _normalize_run(res: dict) -> dict:
        try:
            code_val = int(res.get("code", 0))
        except (ValueError, TypeError):
            code_val = 1
        normalized = {
            "stdout": res.get("stdout", ""),
            "stderr": res.get("stderr", ""),
            "code": code_val,
            "output": res.get("output", ""),
        }
        if res.get("engine"):
            normalized["engine"] = res["engine"]
        return normalized

    @staticmethod
    def verify_custom_input(room_id: str, question_id: str, language: str, code: str, stdin: str) -> dict:
        """Run student and reference programs in the execution worker."""
        questions_json = redis_one(["HGET", f"room:{room_id}", "questions"])
        if not questions_json:
            raise KeyError("Room not found")
        questions = json.loads(questions_json)
        question = next((item for item in questions if item.get("id") == question_id), None)
        if not question or question.get("type") != "coding":
            raise KeyError("Coding question not found")

        template_type = question.get("templateType", "scratch")
        driver = (question.get("templates", {}).get(language, {}) or {}).get("driverCode", "")
        from services.compiler import progress

        with progress.span(0, 50, "Your program"):
            student_result = SubmissionService.run_code(room_id, question_id, language, code, stdin)[0]

        reference_code = (question.get("templates", {}).get(language, {}) or {}).get("editorialCode", "")
        if template_type == "solve_function" and driver:
            reference_code = CompilerService.merge_driver_code(language, reference_code, driver)
        with progress.span(50, 100, "Reference solution"):
            reference_raw = CompilerService.run_code(language, reference_code, stdin)
        try:
            reference_code = int(reference_raw.get("code", 0) or 0)
        except (TypeError, ValueError):
            reference_code = 1
        try:
            student_code = int(student_result.get("code", 1))
        except (TypeError, ValueError):
            student_code = 1
        reference_result = {
            "stdout": reference_raw.get("stdout", ""),
            "stderr": reference_raw.get("stderr", ""),
            "code": reference_code,
        }

        student_stdout = str(student_result.get("stdout", "") or "")
        reference_stdout = str(reference_result.get("stdout", "") or "")
        student_error = str(student_result.get("stderr", "") or "")
        reference_error = str(reference_result.get("stderr", "") or "")
        normalize = lambda value: "\n".join(line.strip() for line in value.strip().splitlines() if line.strip())
        student_ok = student_code == 0 and not student_error
        reference_ok = reference_result["code"] == 0 and not reference_error
        verdict = "accepted" if student_ok and reference_ok and normalize(student_stdout) == normalize(reference_stdout) else "wrong_answer"
        if not student_ok:
            verdict = "runtime_error"
        elif not reference_ok:
            verdict = "reference_error"

        return {
            "student": {
                "stdout": student_stdout,
                "stderr": student_error,
                "code": student_code,
                "output": student_result.get("output", ""),
            },
            "verdict": verdict,
            "expectedOutput": reference_stdout,
        }

    @staticmethod
    def generate_test_cases(language: str, code: str, inputs: list, template_type: str, driver_code: str) -> list:
        if template_type == "solve_function" and driver_code:
            code = CompilerService.merge_driver_code(language, code, driver_code)

        task_results = [
            SubmissionService._normalize_run(res)
            for res in CompilerService.execute_batch(language, code, list(inputs or []))
        ]

        outputs = []
        for tr in task_results:
            if tr["code"] != 0 or tr["stderr"]:
                raise ValueError(f"Execution failed: {tr['stderr'] or tr['stdout']}")
            outputs.append(tr["stdout"])

        return outputs
