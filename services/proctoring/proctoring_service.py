import sys
import json
import time
from pathlib import Path

ROOT = Path(__file__).parent.parent.parent
sys.path.insert(0, str(ROOT))

from services.shared.redis_client import (
    redis_cmd, redis_one, kicked_member_rows
)

class ProctoringService:
    DUPLICATE_WINDOW = 1.5  # seconds

    @staticmethod
    def record_violation(room_id: str, student_id: str, violation_type: str) -> dict:
        p_val = redis_one(["HGET", f"room:{room_id}", f"participant:{student_id}"])
        if not p_val:
            raise KeyError("Student not found")

        try:
            p = json.loads(p_val) if isinstance(p_val, str) else p_val
        except Exception:
            p = {}

        if "fullscreenExits" not in p:
            p["fullscreenExits"] = 0
        if "copyPasteAttempts" not in p:
            p["copyPasteAttempts"] = 0

        if violation_type not in ("fullscreen_exit", "copy_paste_attempt"):
            raise ValueError("Unsupported proctoring violation")
        # One gesture is one violation: a second report of the same kind within
        # DUPLICATE_WINDOW seconds (key repeat, a browser firing the event twice,
        # a retried request) is not counted again.
        now = time.time()
        stamp_key = "lastFullscreenExitAt" if violation_type == "fullscreen_exit" else "lastCopyPasteAt"
        duplicate = (now - float(p.get(stamp_key) or 0) < ProctoringService.DUPLICATE_WINDOW
                     or not ProctoringService._claim_gesture(room_id, student_id, violation_type, now))
        count_key = "fullscreenExits" if violation_type == "fullscreen_exit" else "copyPasteAttempts"
        if not duplicate:
            # The count lives in its own atomically incremented field, seeded
            # from the participant record, so racing requests never lose one.
            counter = f"vcount:{student_id}:{violation_type}"
            seed = int(p[count_key] or 0)
            if seed and redis_one(["HGET", f"room:{room_id}", counter]) is None:
                redis_cmd([["HINCRBY", f"room:{room_id}", counter, seed]])   # rooms counted before this field existed
            count = int((redis_cmd([["HINCRBY", f"room:{room_id}", counter, 1]]) or [None])[0] or (seed + 1))
            fresh = redis_one(["HGET", f"room:{room_id}", f"participant:{student_id}"])
            try:
                p = json.loads(fresh) if isinstance(fresh, str) else (fresh or p)
            except Exception:
                pass
            p.setdefault("fullscreenExits", 0)
            p.setdefault("copyPasteAttempts", 0)
            p[stamp_key] = now
            # At least one more than the freshest record; the counter only
            # raises it (it cannot lower it if it is missing or failed).
            try:
                count = int(count)
            except (TypeError, ValueError):
                count = 0
            p[count_key] = max(int(p.get(count_key) or 0) + 1, count)

        # Room settings and participant counters survive page reloads, making
        # the server the source of truth for both violation thresholds.
        room_max = redis_one(["HGET", f"room:{room_id}", "maxCopyPasteAttempts"])
        try:
            max_copy_paste_attempts = max(1, min(int(room_max or 3), 50))
        except (TypeError, ValueError):
            max_copy_paste_attempts = 3
        room_fullscreen_max = redis_one(["HGET", f"room:{room_id}", "maxFullscreenExits"])
        try:
            max_fullscreen_exits = max(1, min(int(room_fullscreen_max or 5), 20))
        except (TypeError, ValueError):
            max_fullscreen_exits = 5

        if not duplicate:
            # A duplicate writes nothing: its copy of the record is older than
            # the counted one and would wipe that count out.
            p["lastFlaggedAt"] = int(now)
            redis_cmd([
                ["HSET", f"room:{room_id}", f"participant:{student_id}", json.dumps(p)],
                ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
            ])
        p.setdefault("lastFlaggedAt", int(now))

        reason = ""
        blocked = not duplicate and (
            violation_type == "copy_paste_attempt"
            and p["copyPasteAttempts"] >= max_copy_paste_attempts
        ) or (
            violation_type == "fullscreen_exit"
            and p["fullscreenExits"] >= max_fullscreen_exits
        )
        if blocked:
            reason = (
                f"Fullscreen exit limit reached ({max_fullscreen_exits})."
                if violation_type == "fullscreen_exit"
                else f"Copy/paste attempt limit reached ({max_copy_paste_attempts})."
            )
            ProctoringService.self_kick(
                room_id,
                student_id,
                reason,
            )

        return {
            "fullscreenExits": p["fullscreenExits"],
            "copyPasteAttempts": p["copyPasteAttempts"],
            "lastFlaggedAt": p["lastFlaggedAt"],
            "blocked": blocked,
            "copyPasteLimit": max_copy_paste_attempts,
            "fullscreenLimit": max_fullscreen_exits,
            "blockedReason": reason if blocked else "",
        }

    @staticmethod
    def _claim_gesture(room_id: str, student_id: str, violation_type: str, now: float) -> bool:
        """Atomically claim one gesture; False when it was already counted.

        Reports of one paste can arrive together (the browser fires several
        events and each request waits for the answer save first). Reading the
        participant's last timestamp is not atomic, so every racing request
        would count; HSETNX on a per-time-slot field lets exactly one win.
        """
        window = ProctoringService.DUPLICATE_WINDOW
        slot = int(now // window)
        base = f"vio:{student_id}:{violation_type}:"
        try:
            won = (redis_cmd([["HSETNX", f"room:{room_id}", f"{base}{slot}", str(now)]]) or [0])[0]
            if not won:
                return False
            previous = redis_one(["HGET", f"room:{room_id}", f"{base}{slot - 1}"])
            redis_cmd([["HDEL", f"room:{room_id}", f"{base}{slot - 2}"]])
            return not (previous and now - float(previous) < window)
        except Exception:
            return True  # never lose a real violation because the claim failed

    @staticmethod
    def self_kick(room_id: str, student_id: str, reason: str = "Terminated: Proctoring Rules Violation") -> bool:
        p_val = redis_one(["HGET", f"room:{room_id}", f"participant:{student_id}"])
        if p_val:
            try:
                p = json.loads(p_val) if isinstance(p_val, str) else p_val
            except Exception:
                p = {}
            p["finished"] = True
            p["finishedAt"] = int(time.time())
            p_json = json.dumps(p)
        else:
            p_json = json.dumps({"finished": True, "finishedAt": int(time.time())})

        pipeline = [
            ["HSET", f"room:{room_id}", f"participant:{student_id}", p_json, f"kicked:{student_id}", reason],
            ["HDEL", f"room:{room_id}", f"score:{student_id}"],
            ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
        ]
        redis_cmd(pipeline)
        return True

    @staticmethod
    def kick_student(room_id: str, student_id: str, mentor_id: str, keep_leaderboard: bool) -> bool:
        raw_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
        if not raw_mentor or raw_mentor != mentor_id:
            raise PermissionError("Unauthorized")

        pipeline = [
            ["HSET", f"room:{room_id}", f"kicked:{student_id}", "Removed by Mentor"],
            ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
        ]
        if not keep_leaderboard:
            pipeline.append(["HDEL", f"room:{room_id}", f"score:{student_id}"])

        redis_cmd(pipeline)
        return True

    @staticmethod
    def reallow_student(room_id: str, student_id: str, mentor_id: str) -> bool:
        raw_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
        if not raw_mentor or raw_mentor != mentor_id:
            raise PermissionError("Unauthorized")

        subs_json = redis_one(["HGET", f"room:{room_id}", f"submissions:{student_id}"])
        submissions = json.loads(subs_json) if subs_json else {}
        total_score = 0
        if submissions:
            for sub_val in submissions.values():
                try:
                    sub = json.loads(sub_val) if isinstance(sub_val, str) else sub_val
                    total_score += sub.get("score", 0)
                except Exception:
                    pass

        p_val = redis_one(["HGET", f"room:{room_id}", f"participant:{student_id}"])
        if p_val:
            try:
                p = json.loads(p_val) if isinstance(p_val, str) else p_val
                p["finished"] = False
                p.pop("finishedAt", None)
                p_json = json.dumps(p)
            except Exception:
                p_json = json.dumps({"finished": False})
        else:
            p_json = json.dumps({"finished": False})

        score_str = str(int(total_score) if isinstance(total_score, (int, float)) and float(total_score).is_integer() else total_score)
        pipeline = [
            ["HDEL", f"room:{room_id}", f"kicked:{student_id}"],
            ["HSET", f"room:{room_id}", f"participant:{student_id}", p_json, f"score:{student_id}", score_str],
            ["EXPIRE", f"room:{room_id}", str(60 * 60 * 24 * 7)],
        ]
        redis_cmd(pipeline)
        return True

    @staticmethod
    def get_kicked_students(room_id: str, mentor_id: str) -> list:
        raw_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
        if not raw_mentor or raw_mentor != mentor_id:
            raise PermissionError("Unauthorized")

        kicked_students = []
        # Only the kicked students' records are read (indexed query).
        for doc in kicked_member_rows(room_id):
            sid, reason, p_val = doc["sid"], doc.get("kicked"), doc.get("participant")
            if p_val:
                try:
                    p = json.loads(p_val) if isinstance(p_val, str) else p_val
                    p["studentId"] = sid
                    p["kickReason"] = reason
                    kicked_students.append(p)
                except Exception:
                    pass
            else:
                kicked_students.append({"studentId": sid, "name": "Unknown", "rollNo": "Unknown", "kickReason": reason})

        return kicked_students
