import sys
import json
import time
from pathlib import Path

ROOT = Path(__file__).parent.parent.parent
sys.path.insert(0, str(ROOT))

from services.shared.redis_client import (
    redis_one, get_room_participants, get_room_leaderboard_dict, get_room_kicked_dict,
    list_member_rows,
)

class LeaderboardService:
    @staticmethod
    def _proctoring_metrics(student_info: dict) -> dict:
        """Expose normalized proctoring counters alongside leaderboard rows."""
        def number(key):
            try:
                return max(0, int(student_info.get(key, 0) or 0))
            except (TypeError, ValueError):
                return 0

        fullscreen_exits = number("fullscreenExits")
        copy_paste_attempts = number("copyPasteAttempts")
        return {
            "fullscreenExits": fullscreen_exits,
            "copyPasteAttempts": copy_paste_attempts,
            "flagCount": fullscreen_exits + copy_paste_attempts,
            "lastFlaggedAt": student_info.get("lastFlaggedAt", 0) or 0,
        }

    @staticmethod
    def _extract_sub_metrics(subs_raw: dict):
        """Safely extract answered count, correct count, and last submission timestamp."""
        if not subs_raw or not isinstance(subs_raw, dict):
            return 0, 0, 0
        answered = len(subs_raw)
        correct = 0
        last_sub_time = 0
        for v in subs_raw.values():
            try:
                sub = json.loads(v) if isinstance(v, str) else v
                if isinstance(sub, dict):
                    if sub.get("score", 0) > 0:
                        correct += 1
                    t = sub.get("submittedAt", 0)
                    if t and t > last_sub_time:
                        last_sub_time = t
            except Exception:
                pass
        return answered, correct, last_sub_time

    @staticmethod
    def roll_sort_key(row: dict):
        """Natural roll-number order: "21A2" before "21A10"."""
        import re

        roll = str(row.get("rollNo") or "").strip()
        if not roll or roll == "-":
            return ([(2, "")], str(row.get("studentId") or ""))  # missing roll numbers last
        parts = re.split(r"(\d+)", roll.upper())
        return ([(0, int(p)) if p.isdigit() else (1, p) for p in parts if p], str(row.get("studentId") or ""))

    @staticmethod
    def _rank_key(row: dict):
        """Higher score first; on equal scores, whoever reached it first
        (earliest last submission); then a stable id tie-break."""
        last = row.get("lastSubmission") or 0
        return (-row["totalScore"], last if last > 0 else float("inf"), row["studentId"])

    @classmethod
    def get_room_leaderboard(cls, room_id: str) -> dict:
        # One projected query: participant record, score, kick reason and
        # precomputed submission counters. Submitted code is never loaded.
        ranked = []
        for doc in list_member_rows(room_id):
            raw_participant = doc.get("participant")
            if raw_participant is None and doc.get("scoreRaw") is None:
                continue  # e.g. a kick record for a student who never joined
            student_info = {"name": "Unknown", "rollNo": "-", "branch": "-", "joinedAt": 0}
            if raw_participant:
                try:
                    parsed = json.loads(raw_participant) if isinstance(raw_participant, str) else raw_participant
                    if isinstance(parsed, dict):
                        student_info = parsed
                except Exception:
                    pass
            try:
                total_score = float(doc.get("score") or 0)
            except (TypeError, ValueError):
                total_score = 0.0
            kicked = doc.get("kicked")
            ranked.append({
                "studentId": doc["sid"],
                "name": student_info.get("name", "Unknown"),
                "rollNo": student_info.get("rollNo", "-"),
                "branch": student_info.get("branch", "-"),
                "totalScore": int(total_score),
                "answered": int(doc.get("subAnswered") or 0),
                "correct": int(doc.get("subCorrect") or 0),
                "lastSubmission": int(doc.get("subLast") or 0),
                "joinedAt": int(student_info.get("joinedAt", 0) or 0),
                "isBlocked": kicked is not None,
                "blockReason": kicked or "",
                **cls._proctoring_metrics(student_info),
            })

        ranked.sort(key=cls._rank_key)
        # Competition ranking: equal scores share a rank (1, 2, 2, 4).
        previous_score = None
        for position, row in enumerate(ranked, start=1):
            if row["totalScore"] != previous_score:
                rank = position
                previous_score = row["totalScore"]
            row["rank"] = rank

        questions_json = redis_one(["HGET", f"room:{room_id}", "questions"])
        max_score = 0
        total_questions = 0
        if questions_json:
            try:
                questions = json.loads(questions_json)
                total_questions = len(questions)
                max_score = sum(int(q.get("marks", 0)) for q in questions)
            except Exception:
                pass

        # ── Per-student time remaining ────────────────────────────────
        # A timed room starts one shared clock, but a student who joins late
        # gets their own window, so each row needs its own deadline.
        raw_timing = redis_one(["HMGET", f"room:{room_id}", "timed", "duration", "startedAt", "status"]) or [None, None, None, None]
        timed = str(raw_timing[0] or "0") == "1"
        try:
            duration_minutes = int(raw_timing[1] or 0)
        except (TypeError, ValueError):
            duration_minutes = 0
        try:
            room_started_at = int(raw_timing[2] or 0)
        except (TypeError, ValueError):
            room_started_at = 0
        room_status = raw_timing[3] or "waiting"
        now = int(time.time())
        duration_seconds = duration_minutes * 60

        for row in ranked:
            if not timed or not duration_seconds or not room_started_at:
                row["startedAt"] = 0
                row["remainingSeconds"] = None
                continue
            # Everyone's clock runs from the exam's start (the scheduled time for a
            # scheduled exam); a student who joins late has less time left, not more.
            row["startedAt"] = room_started_at
            row["remainingSeconds"] = max(0, duration_seconds - (now - room_started_at))

        return {
            "leaderboard": ranked,
            "maxScore": max_score,
            "totalQuestions": total_questions,
            "timed": timed,
            "durationMinutes": duration_minutes,
            "startedAt": room_started_at,
            "status": room_status,
            "serverNow": now,
        }

    @staticmethod
    def get_student_submissions(room_id: str, student_id: str, mentor_id: str, is_student: bool) -> dict:
        raw_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
        if not raw_mentor:
            raise KeyError("Room not found")
        if not is_student and raw_mentor != mentor_id:
            raise PermissionError("Unauthorized")

        subs_json = redis_one(["HGET", f"room:{room_id}", f"submissions:{student_id}"])
        submissions_raw = json.loads(subs_json) if subs_json else {}
        submissions = {}
        if submissions_raw:
            for q_id, sub_val in submissions_raw.items():
                try:
                    submissions[q_id] = json.loads(sub_val) if isinstance(sub_val, str) else sub_val
                except Exception:
                    pass
        return submissions

    @staticmethod
    def get_room_archive(room_id: str, mentor_id: str) -> dict:
        fields = ["title", "mentorId", "timed", "duration", "status", "createdAt", "startedAt", "endedAt", "questions", "participants", "datasets", "kicked", "leaderboard"]
        raw = redis_one(["HMGET", f"room:{room_id}"] + fields)
        if not raw or raw[1] is None:
            raise KeyError("Room not found")
        if raw[1] != mentor_id:
            raise PermissionError("Unauthorized")

        meta_keys = ["title", "mentorId", "timed", "duration", "status", "createdAt", "startedAt", "endedAt"]
        meta = {}
        for k, v in zip(meta_keys, raw[:8]):
            if v is not None:
                meta[k] = v

        questions = json.loads(raw[8]) if raw[8] else []
        participants_raw = get_room_participants(room_id)
        datasets_raw = json.loads(raw[10]) if raw[10] else {}
        kicked = get_room_kicked_dict(room_id)
        leaderboard = get_room_leaderboard_dict(room_id)

        submissions = {}
        for doc in list_member_rows(room_id, include_submissions=True):
            subs_json = doc.get("submissions")
            if doc["sid"] not in participants_raw or not subs_json:
                continue
            try:
                raw_subs = json.loads(subs_json) if isinstance(subs_json, str) else subs_json
                parsed_subs = {}
                for qid, sub_val in raw_subs.items():
                    try:
                        parsed_subs[qid] = json.loads(sub_val) if isinstance(sub_val, str) else sub_val
                    except Exception:
                        parsed_subs[qid] = sub_val
                submissions[doc["sid"]] = parsed_subs
            except Exception:
                pass

        return {
            "roomId": room_id,
            "meta": meta,
            "questions": questions,
            "datasets": datasets_raw,
            "participants": participants_raw,
            "kicked": kicked,
            "leaderboard": leaderboard,
            "submissions": submissions,
        }
