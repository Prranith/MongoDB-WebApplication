import sys
import json
import re
import string
import random
import time
import uuid
import copy
from pathlib import Path

ROOT = Path(__file__).parent.parent.parent
sys.path.insert(0, str(ROOT))

import os

from services.shared.redis_client import (
    redis_cmd, redis_one, hgetall, room_key,
    get_room_participants, get_room_leaderboard_dict, get_room_kicked_dict,
    create_room_document, find_member, get_kick_reason, get_participant, reserve_member_slot,
    release_member_slot, start_room_if_due,
)
from services.shared import retention, room_ids

# A scheduled start must be at least this far ahead and at most this far out.
SCHEDULE_MIN_LEAD_SECONDS = 60
SCHEDULE_MAX_AHEAD_SECONDS = 90 * 24 * 60 * 60

# Seats per exam room. Per-student data lives in its own documents, so this
# is a product limit, not a storage one.
MAX_STUDENTS_PER_ROOM = max(1, int(os.getenv("EXAM_MAX_STUDENTS", "5000")))
# Students in the waiting room see the latest arrivals, not all 5000 names.
STUDENT_PARTICIPANT_PREVIEW = 100

class RoomService:
    @staticmethod
    def _student_safe_questions(questions):
        """Return the exam paper without reference answers or editorial code.

        Students may run sample cases in the browser, so sample inputs and
        frozen sample outputs are intentionally public. Hidden expected
        outputs, editorial solutions, expected queries, and answer keys must
        never be included in the room bootstrap payload.
        """
        safe_questions = []
        for original in questions or []:
            q = copy.deepcopy(original)
            q.pop("expectedQuery", None)
            if q.get("type") == "mcq":
                q.pop("correctOption", None)
                q.pop("correctOptions", None)
            elif q.get("type") == "coding":
                public_cases = []
                for case in q.get("testCases", []) or []:
                    if not case.get("isSample"):
                        continue
                    public_cases.append({
                        "input": case.get("input", ""),
                        "expectedOutput": case.get("expectedOutput", ""),
                        "isSample": True,
                    })
                q["testCases"] = public_cases
                templates = {}
                for language, template in (q.get("templates") or {}).items():
                    if not isinstance(template, dict):
                        continue
                    templates[language] = {
                        key: template.get(key, "")
                        for key in ("starterCode", "driverCode")
                        if key in template
                    }
                q["templates"] = templates
                q.pop("editorialCode", None)
            safe_questions.append(q)
        return safe_questions

    @staticmethod
    def reserve_room_id(on_attempt=None) -> tuple:
        """Reserve a Zoom-style ID for the create form: ``(room_id, token)``."""
        return room_ids.reserve("exam", on_attempt=on_attempt)

    @staticmethod
    def validate_schedule(scheduled_start_at, now=None) -> int:
        """A scheduled start (epoch seconds) or 0; raises ValueError when invalid."""
        if scheduled_start_at in (None, "", 0, "0"):
            return 0
        try:
            value = int(float(scheduled_start_at))
        except (TypeError, ValueError):
            raise ValueError("Scheduled start time is invalid")
        if value > 10**11:  # milliseconds from a browser
            value //= 1000
        now = int(now if now is not None else time.time())
        if value < now + SCHEDULE_MIN_LEAD_SECONDS:
            raise ValueError("Scheduled start time must be at least a minute in the future")
        if value > now + SCHEDULE_MAX_AHEAD_SECONDS:
            raise ValueError("Scheduled start time must be within the next 90 days")
        return value

    @classmethod
    def create_room(cls, title: str, mentor_id: str, timed: bool, duration: int, fullscreen_mode: bool, block_copypaste: bool, max_exits: int, max_copy_paste_attempts: int = 3, requested_room_id: str = "", reservation_token: str = "", scheduled_start_at=0) -> dict:
        now = int(time.time())
        scheduled = cls.validate_schedule(scheduled_start_at, now)

        fullscreen_val = "1" if fullscreen_mode else "0"
        block_cp_val = "1" if block_copypaste else "0"
        max_exits_val = str(max(1, min(int(max_exits or 5), 20)))
        max_copy_paste_val = str(max(1, min(int(max_copy_paste_attempts or 3), 50)))

        fields = {
            "title": title,
            "mentorId": mentor_id,
            "timed": "1" if timed else "0",
            "duration": str(duration),
            "status": "waiting",
            "createdAt": str(now),
            "fullscreenMode": fullscreen_val,
            "blockCopyPaste": block_cp_val,
            "maxFullscreenExits": max_exits_val,
            "maxCopyPasteAttempts": max_copy_paste_val,
            "paperVersion": uuid.uuid4().hex,
        }
        if scheduled:
            fields["scheduledStartAt"] = str(scheduled)
            fields["scheduleReady"] = "0"  # set when the mentor prepares the paper
        # The ID reserved for the create form is used when its token matches;
        # otherwise fresh IDs are reserved. The insert (ID = document key) is
        # atomic, so two rooms can never share an ID.
        room_id = None
        for candidate in room_ids.allocate("exam", requested_room_id, reservation_token):
            if create_room_document(candidate, fields):
                room_id = candidate
                break
        if room_id is None:
            raise RuntimeError("Could not allocate a unique exam room ID; please try again.")

        return {
            "roomId": room_id,
            "mentorId": mentor_id,
            "title": title,
            "scheduledStartAt": scheduled or None,
        }

    @staticmethod
    def set_schedule(room_id: str, mentor_id: str, scheduled_start_at, ready: bool = False) -> dict:
        """Set, change or clear (``scheduled_start_at`` empty) the automatic start.

        ``ready`` is sent after the mentor's console prepared the paper
        (froze expected answers); only a ready room starts automatically.
        """
        meta = hgetall(room_key(room_id))
        if not meta:
            raise KeyError("Room not found")
        if meta.get("mentorId") != mentor_id:
            raise PermissionError("Unauthorized")
        if (meta.get("status") or "waiting") != "waiting":
            raise ValueError("Only an exam that has not started can be scheduled")
        scheduled = RoomService.validate_schedule(scheduled_start_at)
        if scheduled:
            redis_cmd([["HSET", room_key(room_id), "scheduledStartAt", str(scheduled), "scheduleReady", "1" if ready else "0"]])
        else:
            redis_cmd([["HDEL", room_key(room_id), "scheduledStartAt", "scheduleReady"]])
        # Keep everything in the room until a day after the exam has run.
        from services.shared.redis_client import get_exam_db

        clean_id = room_ids.normalize(room_id)
        retention.set_floor(clean_id, retention.schedule_floor(scheduled, meta.get("duration")))
        retention.touch_room(get_exam_db(), clean_id, force=True)
        return {"scheduledStartAt": scheduled or None, "scheduleReady": bool(scheduled and ready)}

    @staticmethod
    def _auto_start(room_id: str, status, scheduled, ready):
        """Start time when a scheduled exam is due (starting it if needed), else None."""
        if (status or "waiting") != "waiting" or str(ready or "") != "1":
            return None
        try:
            scheduled_at = int(float(scheduled or 0))
        except (TypeError, ValueError):
            return None
        if not scheduled_at or scheduled_at > time.time():
            return None
        start_room_if_due(room_id)
        return scheduled_at  # live from the scheduled moment, whoever flipped it

    @staticmethod
    def get_room(room_id: str, client_mentor_id: str = "", student_id: str = "") -> dict:
        """Room bootstrap for the mentor console or a student.

        Every student in a waiting room polls this every few seconds, so the
        shared student view is cached per room for a few seconds (one build
        serves all students on an instance); only the caller's own kick
        status is read per request.
        """
        if client_mentor_id:
            view = RoomService._build_room_view(room_id, client_mentor_id)
        else:
            from services.shared.cache import get_cache_manager

            view = get_cache_manager(default_ttl_seconds=3).get_or_load(
                f"exam:room-student-view:{room_id}",
                lambda: RoomService._build_room_view(room_id, ""),
                ttl_seconds=3,
            )
        view = dict(view)
        is_mentor = bool(view.pop("_isMentor", False))
        view["isMentor"] = is_mentor  # lets a reloaded mentor console resume
        if is_mentor:
            view["kicked"] = get_room_kicked_dict(room_id)
        else:
            reason = get_kick_reason(room_id, student_id) if student_id else None
            view["kicked"] = {student_id: reason} if reason is not None else {}
        return view

    @staticmethod
    def _build_room_view(room_id: str, client_mentor_id: str = "") -> dict:
        fields = [
            "title", "mentorId", "timed", "duration", "status", "createdAt", "startedAt", "endedAt",
            "questions", "datasets", "fullscreenMode", "blockCopyPaste", "maxFullscreenExits",
            "maxCopyPasteAttempts", "paperVersion", "scheduledStartAt", "scheduleReady"
        ]
        raw = redis_one(["HMGET", f"room:{room_id}"] + fields)
        if not raw or all(v is None for v in raw):
            raise KeyError("Room not found")
        auto_started = RoomService._auto_start(room_id, raw[4], raw[15], raw[16])
        if auto_started:
            raw = list(raw)
            raw[4] = "live"
            raw[6] = raw[6] or str(auto_started)

        meta_keys = [
            "title", "mentorId", "timed", "duration", "status", "createdAt", "startedAt", "endedAt",
            "fullscreenMode", "blockCopyPaste", "maxFullscreenExits", "maxCopyPasteAttempts"
        ]
        meta = {}
        for k, v in zip(meta_keys, raw[:8] + [raw[10], raw[11], raw[12], raw[13]]):
            if v is not None:
                meta[k] = v
            else:
                if k in ["fullscreenMode", "blockCopyPaste"]:
                    meta[k] = "0"
                elif k == "maxFullscreenExits":
                    meta[k] = "5"
                elif k == "maxCopyPasteAttempts":
                    meta[k] = "3"
        meta["paperVersion"] = raw[14] or ""
        if raw[15]:
            meta["scheduledStartAt"] = raw[15]
            meta["scheduleReady"] = raw[16] or "0"
        meta["serverTime"] = int(time.time())

        questions_json = raw[8]
        datasets_json = raw[9]

        questions = []
        if questions_json:
            try:
                questions = json.loads(questions_json)
            except Exception:
                pass

        # Strip reference answers and editorial material from student papers.
        is_mentor = client_mentor_id == meta.get("mentorId", "")
        if not is_mentor:
            questions = RoomService._student_safe_questions(questions)

        participants_raw = get_room_participants(room_id)
        participants = []
        for sid, p_val in participants_raw.items():
            try:
                p = json.loads(p_val) if isinstance(p_val, str) else p_val
                p["studentId"] = sid
                if not is_mentor:
                    # Students see who is in the room, not account ids or
                    # proctoring counters of other students.
                    p = {key: p.get(key) for key in ("studentId", "name", "rollNo", "branch", "section", "joinedAt") if key in p}
                participants.append(p)
            except Exception:
                pass
        participants.sort(key=lambda p: (int(p.get("joinedAt") or 0), p.get("studentId", "")))
        participant_count = len(participants)
        if not is_mentor and participant_count > STUDENT_PARTICIPANT_PREVIEW:
            participants = participants[-STUDENT_PARTICIPANT_PREVIEW:]

        datasets_raw = json.loads(datasets_json) if datasets_json else {}
        datasets = []
        for ds_id, ds_val in datasets_raw.items():
            try:
                ds = json.loads(ds_val) if isinstance(ds_val, str) else ds_val
                ds["datasetId"] = ds_id
                datasets.append(ds)
            except Exception:
                pass

        return {
            "roomId": room_id,
            "meta": meta,
            "questions": questions,
            "participants": participants,
            "participantCount": participant_count,
            "datasets": datasets,
            "_isMentor": is_mentor,
        }

    @staticmethod
    def get_coding_grading_inputs(room_id: str, question_id: str) -> list:
        """Return stdin fixtures for local submission execution only.

        Expected outputs are deliberately excluded. The browser needs the
        inputs to run the student's code locally, while the server remains
        the only place that retains authoritative hidden answers.
        """
        raw = redis_one(["HGET", f"room:{room_id}", "questions"])
        if not raw:
            raise KeyError("Room not found")
        try:
            questions = json.loads(raw)
        except Exception as exc:
            raise ValueError("Invalid question paper") from exc
        for question in questions:
            if question.get("id") != question_id:
                continue
            if question.get("type") != "coding":
                raise ValueError("Question is not a coding question")
            return [
                {
                    "index": index,
                    "input": case.get("input", ""),
                    "isSample": bool(case.get("isSample")),
                }
                for index, case in enumerate(question.get("testCases", []) or [])
            ]
        raise KeyError("Question not found")

    @staticmethod
    def get_room_status(room_id: str, student_id: str = "", is_mentor: bool = False) -> dict:
        fields = ["status", "startedAt", "endedAt", "paperVersion", "memberCount", "scheduledStartAt", "scheduleReady"]
        raw = redis_one(["HMGET", f"room:{room_id}"] + fields)
        if not raw or all(v is None for v in raw):
            raise KeyError("Room not found")
        auto_started = RoomService._auto_start(room_id, raw[0], raw[5], raw[6])
        if auto_started:
            raw = list(raw)
            raw[0] = "live"
            raw[1] = raw[1] or str(auto_started)

        status = raw[0] or "waiting"
        started_at = None
        if raw[1]:
            try:
                started_at = int(float(raw[1]))
            except Exception:
                started_at = None

        ended_at = None
        if raw[2]:
            try:
                ended_at = int(float(raw[2]))
            except Exception:
                ended_at = None

        finished = False
        if is_mentor:
            kicked = get_room_kicked_dict(room_id)
        else:
            reason = get_kick_reason(room_id, student_id) if student_id else None
            kicked = {student_id: reason} if reason is not None else {}
            if student_id:
                # A reloaded exam page needs to know whether this student
                # already submitted (one indexed read).
                raw_participant = get_participant(room_id, student_id)
                try:
                    finished = bool((json.loads(raw_participant) if isinstance(raw_participant, str) else raw_participant or {}).get("finished"))
                except (TypeError, ValueError):
                    finished = False

        return {
            "finished": finished,
            "roomStatus": status,
            "startedAt": started_at,
            "endedAt": ended_at,
            "paperVersion": raw[3] or "",
            # Seats taken; clients use it to poll less often in large rooms.
            "participantCount": int(raw[4] or 0) if str(raw[4] or "0").isdigit() else 0,
            "scheduledStartAt": int(float(raw[5])) if raw[5] else None,
            "scheduleReady": str(raw[6] or "") == "1",
            "serverTime": int(time.time()),
            "kicked": kicked
        }

    @staticmethod
    def join_room(room_id: str, name: str, roll_no: str, branch: str, section: str = "A", account_id: str = "") -> dict:
        import re
        
        # 1. Strict Sanitization & Validation
        clean_name = " ".join((name or "").strip().split())
        clean_roll = (roll_no or "").strip().upper()
        clean_branch = (branch or "").strip().upper()
        clean_section = (section or "A").strip().upper()

        if len(clean_name) < 3 or len(clean_name) > 60:
            raise ValueError("Full name must be between 3 and 60 characters.")
        
        if not re.match(r"^[a-zA-Z\s\.\-']+$", clean_name):
            raise ValueError("Full name can only contain letters, spaces, dots, or hyphens.")

        if not re.match(r"^[A-Z0-9\-]{3,20}$", clean_roll):
            raise ValueError("Roll number must be valid alphanumeric (3-20 characters, no spaces or special symbols).")

        if not clean_branch:
            raise ValueError("Branch selection is required.")

        if not re.match(r"^[A-Z0-9\-]{1,10}$", clean_section):
            raise ValueError("Section must be valid alphanumeric (1-10 characters).")

        # 2. Fetch Room State
        fields = ["title", "mentorId", "timed", "duration", "status", "createdAt", "startedAt", "endedAt", "isLocked"]
        raw = redis_one(["HMGET", f"room:{room_id}"] + fields)
        if not raw or all(v is None for v in raw):
            raise KeyError("Room not found")

        meta = {}
        for k, v in zip(fields, raw):
            if v is not None:
                meta[k] = v

        status = meta.get("status", "waiting")
        is_locked = meta.get("isLocked") == "1" or status == "ended"

        # Only the records that can conflict are loaded: students with this
        # roll number or this account (indexed lookups, not a full scan).
        account_id = str(account_id or "")
        matches = find_member(room_id, roll_no=clean_roll, account_id=account_id)
        participants_raw = {doc["sid"]: doc["participant"] for doc in matches if doc.get("participant")}
        kicked_raw = {doc["sid"]: doc["kicked"] for doc in matches if doc.get("kicked") is not None}
        existing_student_id = None

        # 3. Strict Identity Integrity Check
        if participants_raw:
            for sid, p_val in participants_raw.items():
                try:
                    p = json.loads(p_val) if isinstance(p_val, str) else p_val
                    registered_account = str(p.get("accountId") or "")
                    if account_id and registered_account == account_id:
                        if sid in kicked_raw:
                            raise PermissionError(f"kicked:{kicked_raw.get(sid, 'Removed by Mentor')}")
                        if p.get("rollNo", "").strip().upper() != clean_roll:
                            raise PermissionError("This account is already registered in this exam with another roll number.")
                        existing_student_id = sid
                    if p.get("rollNo", "").strip().upper() == clean_roll:
                        reg_name = p.get("name", "").strip()
                        reg_branch = p.get("branch", "").strip().upper()
                        reg_section = p.get("section", "A").strip().upper()

                        if reg_name.lower() != clean_name.lower():
                            raise PermissionError(
                                f"Identity Mismatch: Roll Number '{clean_roll}' is already registered to '{reg_name}' ({reg_branch} - Sec {reg_section}). Impersonation is strictly prohibited."
                            )
                        existing_student_id = sid
                except PermissionError:
                    raise
                except Exception:
                    pass

        # 4. Enforce Room Lock & Admission Rules
        if is_locked and not existing_student_id:
            raise ValueError("This exam room has ended and is permanently locked. New student registrations are closed.")

        if not is_locked and status not in ("waiting", "live"):
            raise ValueError(f"Room is {status or 'closed'}")

        if existing_student_id:
            student_id = existing_student_id
            if student_id in kicked_raw:
                reason = kicked_raw.get(student_id, "Removed by Mentor")
                raise PermissionError(f"kicked:{reason}")

            p_val = participants_raw.get(student_id)
            if p_val:
                try:
                    p = json.loads(p_val) if isinstance(p_val, str) else p_val
                except Exception:
                    p = {}
                if p.get("finished"):
                    raise FileExistsError("already_submitted")
        else:
            # A new seat: taken atomically so concurrent joins cannot exceed
            # the room capacity.
            if not reserve_member_slot(room_id, MAX_STUDENTS_PER_ROOM):
                raise ValueError(f"This exam room is full ({MAX_STUDENTS_PER_ROOM} students).")
            student_id = uuid.uuid4().hex[:12]

        now = int(time.time())
        if existing_student_id:
            p_val = participants_raw.get(existing_student_id)
            orig_joined = now
            if p_val:
                try:
                    p = json.loads(p_val) if isinstance(p_val, str) else p_val
                    orig_joined = p.get("joinedAt", now)
                except Exception:
                    pass
            student_data = {
                "name": clean_name,
                "accountId": account_id,
                "rollNo": clean_roll,
                "branch": clean_branch,
                "section": clean_section,
                "joinedAt": orig_joined
            }
            pipeline = [
                ["HSET", f"room:{room_id}", f"participant:{student_id}", json.dumps(student_data)],
                ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)]
            ]
            existing_score = redis_one(["HGET", f"room:{room_id}", f"score:{student_id}"])
            if existing_score is None:
                subs_json = redis_one(["HGET", f"room:{room_id}", f"submissions:{student_id}"])
                total_score = 0
                if subs_json:
                    try:
                        subs_raw = json.loads(subs_json)
                        for sv in subs_raw.values():
                            s_obj = json.loads(sv) if isinstance(sv, str) else sv
                            total_score += s_obj.get("score", 0)
                    except Exception:
                        pass
                pipeline.insert(1, ["HSET", f"room:{room_id}", f"score:{student_id}", str(total_score)])
        else:
            student_data = {
                "name": clean_name,
                "accountId": account_id,
                "rollNo": clean_roll,
                "branch": clean_branch,
                "section": clean_section,
                "joinedAt": now
            }
            pipeline = [
                ["HSET", f"room:{room_id}", f"participant:{student_id}", json.dumps(student_data), f"score:{student_id}", "0"],
                ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)]
            ]
        try:
            redis_cmd(pipeline)
        except Exception:
            if not existing_student_id:
                release_member_slot(room_id)
            raise

        return {
            "studentId": student_id,
            "roomId": room_id,
            "roomTitle": meta.get("title", ""),
            "roomStatus": meta.get("status", "waiting"),
            "isLocked": is_locked
        }

    @staticmethod
    def toggle_room_lock(room_id: str, mentor_id: str, lock_state: bool) -> bool:
        meta = hgetall(room_key(room_id))
        if not meta:
            raise KeyError("Room not found")
        if meta.get("mentorId") != mentor_id:
            raise PermissionError("Unauthorized")

        val = "1" if lock_state else "0"
        redis_cmd([["HSET", f"room:{room_id}", "isLocked", val]])
        return lock_state

    @staticmethod
    def start_room(room_id: str, mentor_id: str) -> int:
        meta = hgetall(room_key(room_id))
        if not meta:
            raise KeyError("Room not found")
        if meta.get("mentorId") != mentor_id:
            raise PermissionError("Unauthorized")

        now = int(time.time())
        redis_cmd([
            ["HSET", room_key(room_id), "status", "live", "startedAt", str(now)]
        ])
        return now

    @staticmethod
    def end_room(room_id: str, mentor_id: str) -> int:
        meta = hgetall(room_key(room_id))
        if not meta:
            raise KeyError("Room not found")
        if meta.get("mentorId") != mentor_id:
            raise PermissionError("Unauthorized")

        now = int(time.time())
        redis_cmd([
            ["HSET", room_key(room_id), "status", "ended", "endedAt", str(now)]
        ])
        return now

    @staticmethod
    def save_questions(room_id: str, mentor_id: str, questions: list) -> int:
        from services.submission.submission_service import SubmissionService
        from services.sql.sql_service import SqlService

        raw = redis_one(["HMGET", f"room:{room_id}", "mentorId", "questions", "paperVersion", "paperAudit"])
        if not raw or raw[0] is None:
            raise KeyError("Room not found")
        if raw[0] != mentor_id:
            raise PermissionError("Unauthorized")

        old_questions = []
        if raw[1]:
            try:
                old_questions = json.loads(raw[1])
            except Exception:
                pass
        try:
            paper_audit = json.loads(raw[3]) if raw[3] else []
            if not isinstance(paper_audit, list):
                paper_audit = []
        except (TypeError, ValueError):
            paper_audit = []

        old_by_id = {q.get("id"): q for q in old_questions if q.get("id")}
        old_ids = set(old_by_id)
        new_ids = {q.get("id") for q in questions if q.get("id")}
        deleted_ids = old_ids - new_ids

        pipeline = []

        # Refresh frozen data answers when their expected query, dataset, or
        # question type changes; otherwise retain the existing answer.
        for q in questions:
            q_id = q.get("id")
            q_type = q.get("type", "query")
            previous = old_by_id.get(q_id, {})
            previous_dataset_ids = previous.get("datasetIds") or (
                [previous["datasetId"]] if previous.get("datasetId") else []
            )
            dataset_ids = q.get("datasetIds") or ([q["datasetId"]] if q.get("datasetId") else [])
            changed = (
                previous.get("type", "query") != q_type
                or (previous.get("expectedQuery") or "").strip() != (q.get("expectedQuery") or "").strip()
                or previous_dataset_ids != dataset_ids
            )
            answer_field = f"q_answer:{q_id}"
            has_answer = bool(redis_one(["HEXISTS", f"room:{room_id}", answer_field]))
            if q_type not in ("query", "sql"):
                if has_answer:
                    pipeline.append(["HDEL", f"room:{room_id}", answer_field])
                continue
            if not q_id or (has_answer and not changed):
                continue

            query = (q.get("expectedQuery") or "").strip()
            if not query or not dataset_ids:
                if has_answer:
                    pipeline.append(["HDEL", f"room:{room_id}", answer_field])
                continue
            if q_type == "sql":
                res = SqlService.execute_room_query(room_id, dataset_ids, query, limit=10000)
            else:
                res = SubmissionService.execute_room_query(room_id, dataset_ids, query, max_results=100000)
            if res.get("status") != "ok":
                raise RuntimeError(
                    f"Unable to refresh expected answer for question {q_id}: "
                    f"{res.get('error', 'execution failed')}"
                )
            if q_type == "sql":
                answer = {"columns": res.get("columns", []), "rows": res.get("rows", [])[:10000]}
            else:
                answer = res.get("results", [])[:2000]
            pipeline.append(["HSET", f"room:{room_id}", answer_field, json.dumps(answer)])

        if deleted_ids:
            hdel_cmd = ["HDEL", f"room:{room_id}"]
            for q_id in deleted_ids:
                hdel_cmd.append(f"q_answer:{q_id}")
            pipeline.append(hdel_cmd)

        paper_version = uuid.uuid4().hex
        changed_ids = sorted(
            q.get("id") for q in questions
            if q.get("id") and old_by_id.get(q.get("id")) != q
        )
        paper_audit.append({
            "paperVersion": paper_version,
            "mentorId": mentor_id,
            "createdAt": int(time.time()),
            "questionCount": len(questions),
            "changedQuestionIds": changed_ids,
            "removedQuestionIds": sorted(deleted_ids),
        })
        if changed_ids or deleted_ids:
            # A scheduled exam starts automatically only with a prepared
            # paper; any change needs preparing (freezing answers) again.
            pipeline.append(["HSET", f"room:{room_id}", "scheduleReady", "0"])
        pipeline.extend([
            ["HSET", f"room:{room_id}", "questions", json.dumps(questions),
             "paperVersion", paper_version, "paperAudit", json.dumps(paper_audit[-100:])],
            ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
        ])
        redis_cmd(pipeline)
        return len(questions)

    @staticmethod
    def get_paper(room_id: str, mentor_id: str) -> dict:
        fields = [
            "title", "mentorId", "timed", "duration", "fullscreenMode",
            "blockCopyPaste", "maxFullscreenExits", "maxCopyPasteAttempts", "questions", "datasets"
        ]
        raw = redis_one(["HMGET", f"room:{room_id}"] + fields)
        if not raw or raw[1] is None:
            raise KeyError("Room not found")
        if raw[1] != mentor_id:
            raise PermissionError("Unauthorized")

        questions = json.loads(raw[8]) if raw[8] else []
        datasets_dict = json.loads(raw[9]) if raw[9] else {}

        datasets_list = []
        for d_id, d_meta in datasets_dict.items():
            docs_json = redis_one(["HGET", f"room:{room_id}", f"dataset_docs:{d_id}"])
            docs = json.loads(docs_json) if docs_json else []
            datasets_list.append({
                "datasetId": d_id,
                "name": d_meta.get("name", ""),
                "collection": d_meta.get("collection", ""),
                "docs": docs
            })

        return {
            "title": raw[0] or "Quiz",
            "timed": raw[2] or "0",
            "duration": raw[3] or "60",
            "fullscreenMode": raw[4] or "0",
            "blockCopyPaste": raw[5] or "0",
            "maxFullscreenExits": raw[6] or "5",
            "maxCopyPasteAttempts": raw[7] or "3",
            "questions": questions,
            "datasets": datasets_list
        }

    @staticmethod
    def cleanup_room(room_id: str, mentor_id: str) -> bool:
        meta = hgetall(room_key(room_id))
        if not meta:
            raise KeyError("Room not found")
        if meta.get("mentorId") != mentor_id:
            raise PermissionError("Unauthorized")

        # Room metadata, questions, datasets, participants, submissions,
        # scores, kicked records, and query answers are embedded in the room
        # document. Binary question media lives in room-scoped GridFS and must
        # be deleted explicitly before removing the room document.
        from services.exam.media_service import QuestionMediaService
        QuestionMediaService.delete_room_media(room_id)
        redis_one(["DEL", f"room:{room_id}"])
        return True
