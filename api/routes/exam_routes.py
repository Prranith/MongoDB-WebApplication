"""
api/routes/exam_routes.py
Exam Portal API — Room management, questions, submissions, leaderboard.
Decomposed controller layer delegating to domain services.
"""

import sys
import json
from pathlib import Path
from flask import Blueprint, request, jsonify, g, Response, stream_with_context

ROOT = Path(__file__).parent.parent.parent
sys.path.insert(0, str(ROOT))

from services.exam.room_service import RoomService, ScheduledStartError
from services.submission.submission_service import SubmissionService
from services.proctoring.proctoring_service import ProctoringService
from services.leaderboard.leaderboard_service import LeaderboardService
from services.compiler.compiler_service import CompilerService
from services.sql.sql_service import SqlService
from services.exam.media_service import QuestionMediaService
from services.shared.redis_client import redis_one, redis_cmd, get_participant

# Leaderboard rows per page (rooms hold up to EXAM_MAX_STUDENTS students).
MAX_LEADERBOARD_PAGE = 1000
from services.shared.idempotency import get_idempotency_key_from_request, get_persistent_idempotency_handler, serialize_idempotency_body
from services.shared.pagination import encode_cursor, decode_cursor
from services.shared.cache import get_cache_manager
from utils.logger import get_logger, bind_component
from api.routes.progress_stream import progress_stream, reserve_room_id_streamed

exam_bp = Blueprint("exam_bp", __name__)
log = bind_component(get_logger(__name__), "exam_api")


@exam_bp.url_value_preprocessor
def _normalize_room_id(endpoint, values):
    """Accept room IDs as typed or shared ("123 4567 8901") in every URL."""
    if values and "room_id" in values:
        from services.shared import room_ids

        values["room_id"] = room_ids.normalize(values["room_id"])

# Expose the worker execution helper for backwards compatibility.
run_code = CompilerService.run_code
_exam_idem = get_persistent_idempotency_handler(ttl_seconds=900)


def _exam_replay(scope: str = ""):
    key = get_idempotency_key_from_request(request)
    replay = _exam_idem.check_replay(key, method=request.method, path=f"{request.path}|{scope}")
    return (jsonify(replay[1]), replay[0]) if replay else None


def _exam_record(payload, status=200, scope: str = ""):
    _exam_idem.record_response(
        get_idempotency_key_from_request(request), method=request.method,
        path=f"{request.path}|{scope}", status_code=status, body=serialize_idempotency_body(payload),
    )


def _json_response(payload, status=200):
    return jsonify(payload), status


def _public_base_url() -> str:
    """Origin used in emailed links (the deployment the mentor is using)."""
    import os

    configured = (os.getenv("PUBLIC_APP_URL") or "").strip().rstrip("/")
    if configured:
        return configured
    root = request.host_url.rstrip("/")
    host = request.host.split(":")[0]
    if root.startswith("http://") and host not in {"localhost", "127.0.0.1"}:
        root = "https://" + root[len("http://"):]  # Vercel terminates TLS in front of the app
    return root


def _remember_mentor_contact(room_id: str) -> None:
    """Store where the results mail goes; it may be sent from a student's request."""
    user = g.get("user") or {}
    if not user.get("email"):
        return
    try:
        redis_cmd([["HSET", f"room:{room_id}", "mentorEmail", str(user.get("email")),
                    "mentorName", str(user.get("name") or ""), "mailBaseUrl", _public_base_url()]])
    except Exception:
        pass


def _arm_timer(room_id: str) -> None:
    """Book the QStash wake-up that ends a timed exam on time (best effort)."""
    try:
        from services.exam import exam_timer

        exam_timer.arm(room_id, _public_base_url())
    except Exception:
        pass


def _mail_mentor(room_id: str, kind: str, body: dict, force: bool = False) -> dict:
    """Email the exam details to the signed-in mentor (never fails the request)."""
    from services.notifications.exam_mail import send_exam_email

    user = g.get("user") or {}
    if not user.get("email"):
        return {"sent": False, "reason": "not_signed_in"}
    _remember_mentor_contact(room_id)
    result = send_exam_email(
        room_id, kind, user=user, base_url=_public_base_url(),
        tz_offset=body.get("tzOffsetMinutes"), tz_label=str(body.get("tzLabel") or ""), force=force,
    )
    if result.get("reason") == "error":
        log.warning("mentor_mail_failed", room_id=room_id, kind=kind, error=result.get("error"))
    return result


def _account_id(fallback=""):
    """Use the server session identity; fallback is only for local legacy mode."""
    return str((g.get("user") or {}).get("id") or fallback or "")


def _assert_student_account(room_id, student_id):
    """Prevent an authenticated student from submitting as another student."""
    account_id = str((g.get("user") or {}).get("id") or "")
    if not account_id:
        return
    raw = get_participant(room_id, student_id)  # one indexed read, not the whole room
    participant = json.loads(raw) if isinstance(raw, str) else (raw or {})
    if str(participant.get("accountId") or "") != account_id:
        raise PermissionError("This student record belongs to another account")


@exam_bp.route("/api/exam/new-room-id", methods=["GET", "POST"])
@progress_stream
def api_exam_new_room_id():
    """Reserve a free Zoom-style exam room ID for the create form (streams progress)."""
    try:
        return _json_response(reserve_room_id_streamed(RoomService.reserve_room_id))
    except Exception as e:
        return _json_response({"status": "error", "error": str(e)}, status=503)


@exam_bp.route("/api/exam/room/create", methods=["POST"])
def api_exam_create_room():
    """Create a new exam room."""
    log.info("room_create_requested", correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    title = body.get("title", "Untitled Assessment").strip()
    # The authenticated account is the authority; never trust a mentor ID
    # supplied by the browser.
    mentor_id = _account_id(body.get("mentorId", ""))
    flag = lambda name: body.get(name) in (True, 1, "1", "true", "True")
    timed = flag("timed")
    fullscreen_mode = flag("fullscreenMode")
    block_copypaste = flag("blockCopyPaste")
    try:
        duration = int(float(body.get("duration") or 60))
        max_exits = int(float(body.get("maxFullscreenExits") or 5))
        max_copy_paste_attempts = int(float(body.get("maxCopyPasteAttempts") or 3))
    except (TypeError, ValueError):
        return _json_response({"status": "error", "error": "Duration and the proctoring limits must be numbers"}, status=400)

    if not title:
        return _json_response({"status": "error", "error": "Title is required"}, status=400)

    try:
        res = RoomService.create_room(
            title, mentor_id, timed, duration, fullscreen_mode, block_copypaste, max_exits, max_copy_paste_attempts,
            requested_room_id=str(body.get("roomId") or ""),
            reservation_token=str(body.get("roomIdToken") or ""),
            scheduled_start_at=body.get("scheduledStartAt") or 0,
            reveal_hidden_failures=flag("revealHiddenFailures"),
        )
        _remember_mentor_contact(res["roomId"])
        _arm_timer(res["roomId"])
        return _json_response({
            "status": "ok",
            "roomId": res["roomId"],
            "mentorId": res["mentorId"],
            "title": res["title"],
            "scheduledStartAt": res.get("scheduledStartAt"),
        })
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("room_create_failed", error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=503)


@exam_bp.route("/api/exam/room/<room_id>", methods=["GET"])
def api_exam_get_room(room_id: str):
    """Fetch room metadata + questions + participants."""
    mentor_id = _account_id(request.args.get("mentorId", ""))
    student_id = str(request.args.get("studentId") or "")
    log.debug("room_get_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    try:
        res = RoomService.get_room(room_id, mentor_id, student_id=student_id)
        participants = res["participants"]
        # Large rooms: callers may ask for only the most recent arrivals; the
        # total is always reported separately.
        try:
            participants_limit = int(request.args.get("participantsLimit") or 0)
        except ValueError:
            participants_limit = 0
        if participants_limit > 0:
            participants = participants[-participants_limit:]
        return _json_response({
            "status": "ok",
            "roomId": res["roomId"],
            "meta": res["meta"],
            "questions": res["questions"],
            "participants": participants,
            "participantCount": res.get("participantCount", len(res["participants"])),
            "datasets": res["datasets"],
            "kicked": res["kicked"],
            # Lets a reloaded mentor console resume its room.
            "isMentor": bool(res.get("isMentor")),
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except Exception as e:
        log.error("room_get_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/status", methods=["GET"])
def api_exam_get_room_status(room_id: str):
    """Lightweight status check for room metadata and kicked list."""
    log.debug("room_status_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    try:
        res = RoomService.get_room_status(room_id, student_id=str(request.args.get("studentId") or ""))
        return _json_response({
            "status": "ok",
            "roomStatus": res["roomStatus"],
            "startedAt": res["startedAt"],
            "endedAt": res["endedAt"],
            "paperVersion": res["paperVersion"],
            "participantCount": res.get("participantCount", 0),
            # A reloaded exam page shows the thank-you screen instead of the paper.
            "finished": bool(res.get("finished")),
            "scheduledStartAt": res.get("scheduledStartAt"),
            "scheduleReady": bool(res.get("scheduleReady")),
            "serverTime": res.get("serverTime"),
            "kicked": res["kicked"]
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except Exception as e:
        log.error("room_status_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/join", methods=["POST"])
def api_exam_join_room(room_id: str):
    """Student joins a room with strict credential validation."""
    log.info("room_join_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    name = body.get("name", "").strip()
    roll_no = body.get("rollNo", "").strip()
    branch = body.get("branch", "").strip()
    section = body.get("section", "A").strip()

    if not name or not roll_no or not branch:
        return _json_response({"status": "error", "error": "Name, Roll No, and Branch are required"}, status=400)

    try:
        res = RoomService.join_room(
            room_id, name, roll_no, branch, section,
            account_id=str((g.get("user") or {}).get("id") or ""),
        )
        return _json_response({
            "status": "ok",
            "studentId": res["studentId"],
            "roomId": res["roomId"],
            "roomTitle": res["roomTitle"],
            "roomStatus": res["roomStatus"],
            "isLocked": res.get("isLocked", False)
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except PermissionError as e:
        err_msg = str(e)
        if err_msg.startswith("kicked:"):
            return _json_response({"status": "error", "error": "kicked", "message": err_msg[7:]}, status=403)
        return _json_response({"status": "error", "error": err_msg}, status=403)
    except FileExistsError as e:
        return _json_response({
            "status": "error",
            "error": "already_submitted",
            "message": "Thanks for writing the test. Your test is already submitted."
        }, status=403)
    except Exception as e:
        log.error("room_join_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/lock", methods=["POST"])
def api_exam_toggle_lock(room_id: str):
    """Mentor locks or unlocks the room."""
    log.info("room_lock_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    lock_state = bool(body.get("isLocked", True))
    try:
        res = RoomService.toggle_room_lock(room_id, mentor_id, lock_state)
        return _json_response({"status": "ok", "isLocked": res})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("room_lock_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/start", methods=["POST"])
def api_exam_start_room(room_id: str):
    """Mentor starts the exam."""
    log.info("room_start_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    try:
        result = RoomService.start_room(room_id, mentor_id, override_schedule=bool(body.get("overrideSchedule")))
        _arm_timer(room_id)
        # Only a start that actually happened now is emailed (not a repeated click).
        mail = None if result["alreadyLive"] else _mail_mentor(room_id, "started", body)
        return _json_response({"status": "ok", "startedAt": result["startedAt"], "alreadyLive": result["alreadyLive"], "mail": mail})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except ScheduledStartError as e:
        return _json_response({"status": "error", "code": "SCHEDULED", "error": str(e), "scheduledStartAt": e.scheduled_at}, status=409)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("room_start_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/settings", methods=["POST"])
def api_exam_update_settings(room_id: str):
    """Mentor changes the exam's rules (time limit, proctoring) before it starts."""
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    try:
        stored = RoomService.set_settings(room_id, mentor_id, body.get("settings") or {})
        _arm_timer(room_id)
        return _json_response({"status": "ok", "settings": stored})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("room_settings_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/schedule", methods=["POST"])
def api_exam_schedule_room(room_id: str):
    """Mentor sets, changes or clears the automatic start time."""
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    try:
        res = RoomService.set_schedule(room_id, mentor_id, body.get("scheduledStartAt"), ready=bool(body.get("ready")))
        _arm_timer(room_id)
        # Confirming an automatic start mails the mentor the details to forward.
        mail = _mail_mentor(room_id, "scheduled", body) if res.get("scheduledStartAt") and res.get("scheduleReady") else None
        return _json_response({"status": "ok", **res, "mail": mail})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("room_schedule_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/email-details", methods=["POST"])
def api_exam_email_details(room_id: str):
    """Mentor asks for the exam details email (again)."""
    from services.shared.redis_client import hgetall, room_key

    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    meta = hgetall(room_key(room_id))
    if not meta:
        return _json_response({"status": "error", "error": "Room not found"}, status=404)
    if meta.get("mentorId") != mentor_id:
        return _json_response({"status": "error", "error": "Unauthorized"}, status=403)
    status = meta.get("status") or "waiting"
    if status == "live":
        kind = "started"
    elif meta.get("scheduledStartAt") and meta.get("scheduleReady") == "1":
        kind = "scheduled"
    else:
        kind = "details"
    mail = _mail_mentor(room_id, kind, body, force=True)
    if not mail.get("sent"):
        message = {"not_signed_in": "Sign in to receive exam emails.", "no_email": "Your account has no email address."}.get(
            mail.get("reason"), mail.get("error") or "The email could not be sent."
        )
        return _json_response({"status": "error", "error": message, "mail": mail}, status=502 if mail.get("reason") == "error" else 400)
    return _json_response({"status": "ok", "mail": mail})


@exam_bp.route("/api/exam/room/<room_id>/warmup", methods=["POST"])
def api_exam_warmup(room_id: str):
    """Warm this server instance for an exam that starts soon.

    Waiting-room browsers call this once, at a random moment in the last
    minutes before a scheduled start. The request stays open while the
    exam's language runtimes load (Vercel pauses an instance after it has
    responded, so warming happens in-request), and overlapping calls make the
    platform start enough instances for the class before the rush begins.
    """
    import threading as _threading

    from services.compiler import sandbox

    languages = set()
    try:
        raw = redis_one(["HGET", f"room:{room_id}", "questions"])
        for question in json.loads(raw or "[]"):
            if question.get("type") == "coding":
                for lang in question.get("allowedLanguages") or [question.get("language") or "python"]:
                    lang = str(lang or "").lower()
                    languages.add("c" if lang in {"c", "cpp", "c++"} else lang)
    except Exception:
        languages = set()
    thread = sandbox.prewarm(",".join(sorted(languages)) if languages else None)
    if isinstance(thread, _threading.Thread):
        thread.join(timeout=20)
    return _json_response({"status": "ok", "warmed": sorted(languages)})


@exam_bp.route("/api/exam/room/<room_id>/end", methods=["POST"])
def api_exam_end_room(room_id: str):
    """Mentor ends the exam."""
    log.info("room_end_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    try:
        ended_at = RoomService.end_room(room_id, mentor_id)
        from services.notifications.exam_results import send_results_email

        _remember_mentor_contact(room_id)
        mail = send_results_email(room_id, base_url=_public_base_url())
        if mail.get("reason") == "error":
            log.warning("results_mail_failed", room_id=room_id, error=mail.get("error"))
        return _json_response({"status": "ok", "endedAt": ended_at, "mail": mail})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("room_end_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/questions", methods=["POST"])
def api_exam_save_questions(room_id: str):
    """Save questions array for a room."""
    log.info("room_questions_save_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    questions = body.get("questions", [])
    try:
        count = RoomService.save_questions(room_id, mentor_id, questions)
        try:
            schedule_ready = redis_one(["HGET", f"room:{room_id}", "scheduleReady"]) == "1"
        except Exception:
            schedule_ready = False
        return _json_response({"status": "ok", "count": count, "scheduleReady": schedule_ready})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("room_questions_save_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/question/<question_id>/media", methods=["POST"])
def api_exam_upload_question_media(room_id: str, question_id: str):
    """Upload a question image/video to GridFS (mentor-only, max 30 MB)."""
    mentor_id = _account_id(request.form.get("mentorId", "").strip())
    file_storage = request.files.get("file")
    room_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
    if not room_mentor:
        return _json_response({"status": "error", "error": "Room not found"}, status=404)
    if room_mentor != mentor_id:
        return _json_response({"status": "error", "error": "Unauthorized"}, status=403)
    try:
        media = QuestionMediaService.upload(room_id, question_id, file_storage)
        return _json_response({"status": "ok", "media": media})
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("question_media_upload_failed", room_id=room_id, question_id=question_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": "Unable to store media right now"}, status=503)


@exam_bp.route("/api/exam/room/<room_id>/media/<media_id>", methods=["GET"])
def api_exam_get_question_media(room_id: str, media_id: str):
    """Stream a room's question media from GridFS."""
    try:
        meta, stream = QuestionMediaService.get(room_id, media_id)
        def chunks():
            try:
                while True:
                    chunk = stream.read(1024 * 1024)
                    if not chunk:
                        break
                    yield chunk
            finally:
                stream.close()
        response = Response(stream_with_context(chunks()), mimetype=meta.get("contentType", "application/octet-stream"))
        response.headers["Content-Length"] = str(meta.get("size", 0))
        response.headers["Content-Disposition"] = f'inline; filename="{meta.get("filename", "media").replace(chr(34), "")}"'
        response.headers["Cache-Control"] = "private, max-age=3600"
        return response
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except Exception as e:
        log.error("question_media_read_failed", room_id=room_id, media_id=media_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": "Unable to read media"}, status=503)


def _media_mentor_guard(room_id: str, mentor_id: str):
    """Return an error response when the caller is not this room's mentor."""
    room_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
    if not room_mentor:
        return _json_response({"status": "error", "error": "Room not found"}, status=404)
    if room_mentor != mentor_id:
        return _json_response({"status": "error", "error": "Unauthorized"}, status=403)
    return None


@exam_bp.route("/api/exam/room/<room_id>/question/<question_id>/media/chunk", methods=["POST"])
def api_exam_upload_question_media_chunk(room_id: str, question_id: str):
    """Buffer one slice of a chunked question-media upload."""
    mentor_id = _account_id(request.form.get("mentorId", "").strip())
    guard = _media_mentor_guard(room_id, mentor_id)
    if guard is not None:
        return guard

    upload_id = request.form.get("uploadId", "").strip()
    seq = request.form.get("seq", "").strip()
    file_storage = request.files.get("file")
    try:
        chunk = QuestionMediaService.store_chunk(room_id, question_id, upload_id, seq, file_storage)
        return _json_response({"status": "ok", "chunk": chunk})
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("question_media_chunk_failed", room_id=room_id, question_id=question_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": "Unable to store media chunk"}, status=503)


@exam_bp.route("/api/exam/room/<room_id>/question/<question_id>/media/complete", methods=["POST"])
def api_exam_complete_question_media(room_id: str, question_id: str):
    """Assemble buffered chunks into one stored media file."""
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id((body.get("mentorId") or "").strip())
    guard = _media_mentor_guard(room_id, mentor_id)
    if guard is not None:
        return guard

    try:
        media = QuestionMediaService.finalize_upload(
            room_id,
            question_id,
            (body.get("uploadId") or "").strip(),
            body.get("filename") or "media",
            body.get("contentType") or "application/octet-stream",
            body.get("totalChunks"),
        )
        return _json_response({"status": "ok", "media": media})
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("question_media_complete_failed", room_id=room_id, question_id=question_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": "Unable to finalize media upload"}, status=503)


@exam_bp.route("/api/exam/room/<room_id>/question/<question_id>/media/abort", methods=["POST"])
def api_exam_abort_question_media(room_id: str, question_id: str):
    """Discard buffered chunks for an abandoned upload."""
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id((body.get("mentorId") or request.form.get("mentorId", "")).strip())
    guard = _media_mentor_guard(room_id, mentor_id)
    if guard is not None:
        return guard

    try:
        removed = QuestionMediaService.abort_upload(room_id, (body.get("uploadId") or "").strip())
        return _json_response({"status": "ok", "removed": removed})
    except Exception as e:
        log.error("question_media_abort_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": "Unable to abort media upload"}, status=503)


@exam_bp.route("/api/exam/room/<room_id>/question/<question_id>/media/<media_id>", methods=["DELETE"])
def api_exam_delete_question_media(room_id: str, question_id: str, media_id: str):
    """Delete a question's media file from GridFS (mentor-only)."""
    mentor_id = _account_id(request.args.get("mentorId", ""))
    room_mentor = redis_one(["HGET", f"room:{room_id}", "mentorId"])
    if not room_mentor:
        return _json_response({"status": "error", "error": "Room not found"}, status=404)
    if room_mentor != mentor_id:
        return _json_response({"status": "error", "error": "Unauthorized"}, status=403)
    try:
        media = QuestionMediaService.delete(room_id, media_id)
        return _json_response({"status": "ok", "media": media})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except Exception as e:
        log.error("question_media_delete_failed", room_id=room_id, question_id=question_id, media_id=media_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": "Unable to delete media"}, status=503)


@exam_bp.route("/api/exam/room/<room_id>/dataset", methods=["POST"])
def api_exam_upload_dataset(room_id: str):
    """Upload a dataset for a room."""
    log.info("dataset_upload_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    name = body.get("name", "dataset").strip()
    docs = body.get("docs", [])

    if not isinstance(docs, list):
        return _json_response({"status": "error", "error": "docs must be a JSON array"}, status=400)

    try:
        res = SubmissionService.upload_dataset(room_id, mentor_id, name, docs)
        return _json_response({
            "status": "ok",
            "datasetId": res["datasetId"],
            "name": res["name"],
            "collection": res["collection"],
            "docCount": res["docCount"]
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("dataset_upload_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/dataset/<dataset_id>", methods=["DELETE"])
def api_exam_delete_dataset(room_id: str, dataset_id: str):
    """Delete a dataset from a room."""
    log.info("dataset_delete_requested", room_id=room_id, dataset_id=dataset_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    try:
        SubmissionService.delete_dataset(room_id, mentor_id, dataset_id)
        return _json_response({"status": "ok"})
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("dataset_delete_failed", room_id=room_id, dataset_id=dataset_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/dataset/<dataset_id>/schema", methods=["GET"])
def api_exam_dataset_schema(room_id: str, dataset_id: str):
    """Get schema for a room dataset."""
    log.debug("dataset_schema_requested", room_id=room_id, dataset_id=dataset_id, correlation_id=g.get("correlation_id"))
    try:
        res = SubmissionService.get_dataset_schema(room_id, dataset_id)
        return _json_response({
            "status": "ok",
            "schema": res["schema"],
            "collection": res["collection"],
            "docCount": res["docCount"],
            "sampleDocs": res["sampleDocs"]
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=500)
    except Exception as e:
        log.error("dataset_schema_failed", room_id=room_id, dataset_id=dataset_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/query", methods=["POST"])
def api_exam_run_query(room_id: str):
    """Execute a query against a room dataset."""
    log.info("room_query_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    dataset_ids = body.get("datasetIds", [])
    if not dataset_ids and body.get("datasetId"):
        dataset_ids = [body.get("datasetId")]
    query = body.get("query", "").strip()
    limit = int(body.get("limit", 100))
    limit = max(1, min(limit, 100000))

    if not dataset_ids or not query:
        return _json_response({"status": "error", "error": "datasetIds and query are required"}, status=400)

    if body.get("queryType") == "sql" or body.get("type") == "sql":
        result = SqlService.execute_room_query(room_id, dataset_ids, query, limit=limit)
    else:
        result = SubmissionService.execute_room_query(room_id, dataset_ids, query, max_results=limit)
    return _json_response(result)


@exam_bp.route("/api/exam/room/<room_id>/freeze", methods=["POST"])
def api_exam_freeze_answer(room_id: str):
    """Mentor: run query and freeze the answer for a question."""
    log.info("freeze_answer_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    question_id = body.get("questionId", "")
    dataset_ids = body.get("datasetIds", [])
    if not dataset_ids and body.get("datasetId"):
        dataset_ids = [body.get("datasetId")]
    query = body.get("query", "").strip()

    if not question_id or not dataset_ids or not query:
        return _json_response({"status": "error", "error": "questionId, datasetIds, and query are required"}, status=400)

    try:
        if body.get("queryType") == "sql" or body.get("type") == "sql":
            result = SqlService.execute_room_query(room_id, dataset_ids, query, limit=10000)
            if result.get("status") != "ok":
                raise ValueError(result.get("error", "SQL execution failed"))
            res = SubmissionService.freeze_answer(room_id, mentor_id, question_id, dataset_ids, query, query_type="sql", result=result)
        else:
            result = SubmissionService.execute_room_query(room_id, dataset_ids, query, max_results=100000)
            if result.get("status") != "ok":
                raise ValueError(result.get("error", "MongoDB execution failed"))
            res = SubmissionService.freeze_answer(room_id, mentor_id, question_id, dataset_ids, query, result=result)
        return _json_response({
            "status": "ok",
            "questionId": res["questionId"],
            "docCount": res["docCount"],
            "preview": res["preview"]
        })
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("freeze_answer_failed", room_id=room_id, question_id=question_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


def _truthy(value) -> bool:
    return value in (True, "true", "True", 1, "1")


def _submit_through_queue(room_id, student_id, question_id, marks, body, scope):
    """Graded coding submissions go through the grading queue.

    Returns the response, or None for answers graded inline as before (MCQ,
    query and SQL questions, autosaves, dry runs, or the queue switched off or
    unreachable).
    """
    from services.exam import grading_queue

    if not grading_queue.enabled() or _truthy(body.get("isAutoSave")) or _truthy(body.get("dryRun")):
        return None
    question = SubmissionService.check_submittable(room_id, student_id, question_id)
    if question.get("type") != "coding":
        return None
    try:
        job = grading_queue.enqueue(room_id, student_id, question_id, marks, body, str(body.get("submissionKey") or ""))
        if job.get("status") in (grading_queue.QUEUED, grading_queue.RUNNING):
            grading_queue.grade_own(job["_id"])      # graded now when a slot is free
            job = grading_queue.get_job(job["_id"]) or job
        payload = grading_queue.status_payload(job)
    except grading_queue.GradingQueueUnavailable:
        log.warning("grading_queue_unavailable_inline", room_id=room_id)
        return None
    grading = payload.get("grading")
    if grading == grading_queue.DONE:
        recorded = dict(payload)
        if recorded.get("cases"):
            recorded["cases"] = [{k: v for k, v in case.items() if k != "detail"} for case in recorded["cases"]]
        _exam_record(recorded, scope=scope)
        return _json_response(payload)
    if grading == grading_queue.FAILED:
        if payload.get("error") == "kicked":
            return _json_response(payload, status=403)
        return _json_response(payload, status=400 if job.get("errorKind") == "invalid" else 500)
    log.info("submission_queued", room_id=room_id, job_id=job["_id"], position=payload.get("position"))
    return _json_response(payload)


@exam_bp.route("/api/exam/room/<room_id>/grading/<job_id>", methods=["GET"])
def api_exam_grading_status(room_id: str, job_id: str):
    """A queued submission's status. While it waits, this request also grades
    waiting submissions (oldest first) if a grading slot is free."""
    from services.exam import grading_queue

    student_id = request.args.get("studentId", "")
    try:
        _assert_student_account(room_id, student_id)
        job = grading_queue.get_job(job_id)
        if not job or job.get("roomId") != room_id or job.get("studentId") != student_id:
            return _json_response({"status": "error", "error": "Submission not found"}, status=404)
        if job.get("status") in (grading_queue.QUEUED, grading_queue.RUNNING):
            grading_queue.drain(prefer_job_id=job_id)
            job = grading_queue.get_job(job_id) or job
        payload = grading_queue.status_payload(job)
        if payload.get("error") == "kicked":
            return _json_response(payload, status=403)
        return _json_response(payload)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except grading_queue.GradingQueueUnavailable as e:
        return _json_response({"status": "error", "error": str(e)}, status=503)


@exam_bp.route("/api/exam/grading/drain", methods=["POST"])
def api_exam_grading_drain():
    """Safety net for an outside scheduler (e.g. cron-job.org): grade waiting
    submissions when no student is around to trigger it. Needs the secret."""
    import hmac
    import os
    from services.exam import grading_queue

    secret = os.getenv("EXAM_GRADING_DRAIN_SECRET", "").strip()
    given = request.headers.get("X-Grading-Secret", "")
    if not secret or not hmac.compare_digest(secret, given):
        return _json_response({"status": "error", "error": "Not found"}, status=404)
    return _json_response({"status": "ok", "graded": grading_queue.drain()})


@exam_bp.route("/api/exam/room/<room_id>/submit", methods=["POST"])
@progress_stream
def api_exam_submit_answer(room_id: str):
    """Student submits an answer."""
    log.info("submission_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    student_id = body.get("studentId", "")
    question_id = body.get("questionId", "")
    q_type = body.get("type", "query")
    try:
        marks = int(body.get("marks", 0))
    except (TypeError, ValueError):
        return _json_response({"status": "error", "error": "marks must be a number"}, status=400)

    if not student_id or not question_id:
        return _json_response({"status": "error", "error": "studentId and questionId are required"}, status=400)
    scope = f"{student_id}|{question_id}"

    try:
        _assert_student_account(room_id, student_id)
        # A retried request is answered from the record, but only for the same
        # student and question, and only after the account check above.
        replay = _exam_replay(scope)
        if replay:
            return replay
        queued = _submit_through_queue(room_id, student_id, question_id, marks, body, scope)
        if queued is not None:
            return queued
        res = SubmissionService.submit_answer(room_id, student_id, question_id, q_type, marks, body)
        
        # Check if it was an auto-save operation
        if res.get("autoSaved"):
            payload = {
                "status": "ok",
                "score": res["score"],
                "maxMarks": res["maxMarks"],
                "autoSaved": True
            }
            _exam_record(payload, scope=scope)
            return _json_response(payload)

        ret_data = {
            "status": "ok",
            "score": res["score"],
            "maxMarks": res["maxMarks"],
            "correct": res["correct"]
        }
        if res.get("dryRun"):
            ret_data["dryRun"] = True
        if q_type == "coding":
            ret_data["passedCount"] = res["passedCount"]
            ret_data["totalCount"] = res["totalCount"]
            for key in ("cases", "verdict", "error", "runtimeMs"):
                if key in res:
                    ret_data[key] = res[key]

        # The stored copy (used if the browser retries) never holds the optional
        # hidden-case detail: a retry loses it, it can never leak through the record.
        recorded = dict(ret_data)
        if recorded.get("cases"):
            recorded["cases"] = [{k: v for k, v in case.items() if k != "detail"} for case in recorded["cases"]]
        _exam_record(recorded, scope=scope)
        return _json_response(ret_data)
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except PermissionError as e:
        err_msg = str(e)
        if err_msg.startswith("kicked:"):
            return _json_response({"status": "error", "error": "kicked", "message": err_msg[7:]}, status=403)
        return _json_response({"status": "error", "error": err_msg}, status=403)
    except Exception as e:
        log.error("submission_failed", room_id=room_id, student_id=student_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/question/<question_id>/expected-preview", methods=["GET"])
def api_exam_expected_preview(room_id: str, question_id: str):
    """Retrieve frozen expected answer preview."""
    log.debug("expected_preview_requested", room_id=room_id, question_id=question_id, correlation_id=g.get("correlation_id"))
    try:
        res = SubmissionService.get_expected_preview(room_id, question_id)
        return _json_response({
            "status": "ok",
            "docCount": res["docCount"],
            "preview": res["preview"]
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=500)
    except Exception as e:
        log.error("expected_preview_failed", room_id=room_id, question_id=question_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/student/<student_id>/finish", methods=["POST"])
def api_exam_student_finish(room_id: str, student_id: str):
    """Submit the final exam for a student."""
    log.info("student_finish_requested", room_id=room_id, student_id=student_id, correlation_id=g.get("correlation_id"))
    replay = _exam_replay()
    if replay:
        return replay
    try:
        _assert_student_account(room_id, student_id)
        SubmissionService.finish_exam(room_id, student_id)
        payload = {"status": "ok"}
        _exam_record(payload)
        return _json_response(payload)
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except Exception as e:
        log.error("student_finish_failed", room_id=room_id, student_id=student_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/student/<student_id>/self-kick", methods=["POST"])
def api_exam_student_self_kick(room_id: str, student_id: str):
    """Student is self-kicked due to proctoring violation."""
    log.info("student_self_kick_requested", room_id=room_id, student_id=student_id, correlation_id=g.get("correlation_id"))
    try:
        req_data = request.get_json(silent=True) or {}
        reason = req_data.get("reason", "Terminated: Proctoring Rules Violation")
    except:
        reason = "Terminated: Proctoring Rules Violation"

    try:
        _assert_student_account(room_id, student_id)
        ProctoringService.self_kick(room_id, student_id, reason)
        return _json_response({"status": "ok"})
    except Exception as e:
        log.error("student_self_kick_failed", room_id=room_id, student_id=student_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/leaderboard", methods=["GET"])
def api_exam_leaderboard(room_id: str):
    """Fetch leaderboard from room."""
    log.debug("leaderboard_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    try:
        # Pages of up to 1000 rows: the mentor table shows one page, exports
        # walk every page. The ranked list is built once per room every 2 s
        # (one projected query) and shared by all pages and pollers.
        limit = max(1, min(int(request.args.get("limit", 100)), MAX_LEADERBOARD_PAGE))
        offset = max(0, int(request.args.get("offset", 0) or 0))
        sort = request.args.get("sort", "score")
        query = str(request.args.get("q") or "").strip().lower()
        cursor = request.args.get("cursor")
        cache = get_cache_manager(default_ttl_seconds=2)
        res = cache.get_or_load(
            f"exam:leaderboard:{room_id}",
            lambda: LeaderboardService.get_room_leaderboard(room_id),
            ttl_seconds=2,
        )
        rows = res["leaderboard"]
        if query:
            rows = [r for r in rows if query in str(r.get("name", "")).lower() or query in str(r.get("rollNo", "")).lower()]
        if sort == "roll":
            rows = sorted(rows, key=LeaderboardService.roll_sort_key)
        total = len(rows)
        rows = rows[offset:] if offset else list(rows)
        if cursor:
            try:
                after = str(decode_cursor(cursor).get("studentId", ""))
                index = next((i for i, row in enumerate(rows) if row.get("studentId") == after), None)
                if index is None:
                    return _json_response({"status": "error", "error": "Invalid leaderboard cursor"}, status=400)
                rows = rows[index + 1:]
            except ValueError:
                return _json_response({"status": "error", "error": "Invalid leaderboard cursor"}, status=400)
        page = rows[:limit]
        has_more = len(rows) > limit
        next_cursor = encode_cursor({"studentId": page[-1]["studentId"]}) if has_more and page else None
        return _json_response({
            "status": "ok",
            "leaderboard": page,
            "total": total,
            "offset": offset,
            "nextCursor": next_cursor,
            "hasMore": has_more,
            "maxScore": res["maxScore"],
            "totalQuestions": res["totalQuestions"]
        })
    except Exception as e:
        log.error("leaderboard_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/cleanup", methods=["DELETE", "POST"])
def api_exam_cleanup_room(room_id: str):
    """Delete room from Redis."""
    log.info("room_cleanup_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    try:
        RoomService.cleanup_room(room_id, mentor_id)
        return _json_response({"status": "ok"})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("room_cleanup_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/student/<student_id>/violation", methods=["POST"])
def api_exam_student_violation(room_id: str, student_id: str):
    """Student reports a proctoring violation."""
    log.info("violation_record_requested", room_id=room_id, student_id=student_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    violation_type = body.get("violationType", "")
    try:
        _assert_student_account(room_id, student_id)
        res = ProctoringService.record_violation(room_id, student_id, violation_type)
        return _json_response({
            "status": "ok",
            "fullscreenExits": res["fullscreenExits"],
            "copyPasteAttempts": res["copyPasteAttempts"],
            "lastFlaggedAt": res["lastFlaggedAt"],
            "blocked": res.get("blocked", False),
            "copyPasteLimit": res.get("copyPasteLimit", 3),
            "fullscreenLimit": res.get("fullscreenLimit", 5),
            "blockedReason": res.get("blockedReason", ""),
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except Exception as e:
        log.error("violation_record_failed", room_id=room_id, student_id=student_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/student/<student_id>", methods=["DELETE"])
def api_exam_remove_student(room_id: str, student_id: str):
    """Mentor removes/kicks a student from the exam room."""
    log.info("student_remove_requested", room_id=room_id, student_id=student_id, correlation_id=g.get("correlation_id"))
    mentor_id = _account_id(request.args.get("mentorId", ""))
    keep_leaderboard = request.args.get("keepInLeaderboard", "0") == "1"
    try:
        ProctoringService.kick_student(room_id, student_id, mentor_id, keep_leaderboard)
        return _json_response({"status": "ok", "studentId": student_id})
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("student_remove_failed", room_id=room_id, student_id=student_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/student/<student_id>/reallow", methods=["POST"])
def api_exam_reallow_student(room_id: str, student_id: str):
    """Mentor re-allows a kicked student."""
    log.info("student_reallow_requested", room_id=room_id, student_id=student_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId", ""))
    try:
        ProctoringService.reallow_student(room_id, student_id, mentor_id)
        return _json_response({"status": "ok"})
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("student_reallow_failed", room_id=room_id, student_id=student_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/kicked", methods=["GET"])
def api_exam_kicked_list(room_id: str):
    """Mentor fetches the list of kicked students."""
    log.debug("kicked_list_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    mentor_id = _account_id(request.args.get("mentorId", ""))
    try:
        kicked = ProctoringService.get_kicked_students(room_id, mentor_id)
        return _json_response({"status": "ok", "kicked": kicked})
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("kicked_list_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/student/<student_id>/submissions", methods=["GET"])
def api_exam_student_submissions(room_id: str, student_id: str):
    """Mentor fetches submissions for a student or student restores state."""
    log.debug("student_submissions_requested", room_id=room_id, student_id=student_id, correlation_id=g.get("correlation_id"))
    mentor_id = _account_id(request.args.get("mentorId", ""))
    is_student_themselves = request.args.get("isStudent", "") == "1"
    try:
        if is_student_themselves:
            _assert_student_account(room_id, student_id)
        submissions = LeaderboardService.get_student_submissions(room_id, student_id, mentor_id, is_student_themselves)
        return _json_response({"status": "ok", "submissions": submissions})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("student_submissions_failed", room_id=room_id, student_id=student_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/timer", methods=["POST"])
def api_exam_timer():
    """QStash wake-up call: end a timed exam at its deadline, or relay to the next hop."""
    from services.exam import exam_timer

    raw = request.get_data(cache=True) or b""
    if not exam_timer.verify_signature(request.headers.get("Upstash-Signature", ""), raw):
        return _json_response({"status": "error", "error": "invalid signature"}, status=401)
    try:
        payload = json.loads(raw.decode("utf-8") or "{}")
    except ValueError:
        return _json_response({"status": "error", "error": "bad body"}, status=400)
    result = exam_timer.handle(payload)   # errors -> 500, so QStash retries
    log.info("exam_timer_called", room_id=payload.get("roomId"), **{k: v for k, v in result.items() if k in ("action", "reason")})
    return _json_response({"status": "ok", **result})


@exam_bp.route("/api/exam/room/<room_id>/archive/download", methods=["GET"])
def api_exam_room_archive_download(room_id: str):
    """Archive download from the results email: a signed link valid for 24 hours, no sign-in."""
    from flask import Response
    from services.notifications.exam_results import verify_archive

    if not verify_archive(room_id, request.args.get("exp"), request.args.get("sig")):
        return _json_response({"status": "error", "error": "This download link is invalid or has expired."}, status=403)
    try:
        owner = redis_one(["HGET", f"room:{room_id}", "mentorId"])
        if not owner:
            raise KeyError("Room not found")
        archive = LeaderboardService.get_room_archive(room_id, owner)
        payload = json.dumps({"status": "ok", **{k: archive[k] for k in (
            "roomId", "meta", "questions", "datasets", "participants", "kicked", "leaderboard", "submissions")}}, default=str)
        return Response(payload, mimetype="application/json", headers={
            "Content-Disposition": f'attachment; filename="codeleaf-exam-{room_id}-archive.json"',
            "Cache-Control": "no-store",
        })
    except KeyError:
        return _json_response({"status": "error", "error": "This exam's data has already been deleted."}, status=404)


@exam_bp.route("/api/exam/room/<room_id>/archive", methods=["GET"])
def api_exam_room_archive(room_id: str):
    """Fetch all room data as a single JSON file."""
    log.debug("room_archive_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    mentor_id = _account_id(request.args.get("mentorId", ""))
    try:
        archive = LeaderboardService.get_room_archive(room_id, mentor_id)
        return _json_response({
            "status": "ok",
            "roomId": archive["roomId"],
            "meta": archive["meta"],
            "questions": archive["questions"],
            "datasets": archive["datasets"],
            "participants": archive["participants"],
            "kicked": archive["kicked"],
            "leaderboard": archive["leaderboard"],
            "submissions": archive["submissions"]
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("room_archive_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/paper", methods=["GET"])
def api_exam_get_paper(room_id: str):
    """Retrieve full question paper for export."""
    log.debug("paper_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    mentor_id = _account_id(request.args.get("mentorId", ""))
    try:
        paper = RoomService.get_paper(room_id, mentor_id)
        return _json_response({
            "status": "ok",
            "title": paper["title"],
            "timed": paper["timed"],
            "duration": paper["duration"],
            "fullscreenMode": paper["fullscreenMode"],
            "blockCopyPaste": paper["blockCopyPaste"],
            "maxFullscreenExits": paper["maxFullscreenExits"],
            "maxCopyPasteAttempts": paper["maxCopyPasteAttempts"],
            "revealHiddenFailures": paper["revealHiddenFailures"],
            "questions": paper["questions"],
            "datasets": paper["datasets"]
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("paper_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/run", methods=["POST"])
@progress_stream
def api_exam_run_code(room_id: str):
    """Run code directly in the API process."""
    log.info("run_code_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    try:
        body = request.get_json(force=True, silent=True) or {}
        question_id = body.get("questionId")
        student_id = str(body.get("studentId") or "")
        language = body.get("language", "python")
        code = body.get("code", "")
        stdins = body.get("stdins")

        if not student_id:
            return _json_response({"status": "error", "error": "studentId is required"}, status=400)
        _assert_student_account(room_id, student_id)
        if RoomService.get_room_status(room_id).get("roomStatus") != "live":
            return _json_response({"status": "error", "error": "Exam is not live"}, status=403)
        if isinstance(stdins, list) and len(stdins) > 20:
            return _json_response({"status": "error", "error": "Too many execution inputs"}, status=400)

        if body.get("mode") == "samples":
            # Run is temporary and ungraded: sample cases only. Hidden cases
            # are checked by Submit.
            result = SubmissionService.run_sample_cases(room_id, question_id, language, code)
            return _json_response({"status": "ok", **result})

        if isinstance(stdins, list):
            results = SubmissionService.run_code(room_id, question_id, language, code, stdins)
            return _json_response({
                "status": "ok",
                "results": results
            })
        else:
            stdin = body.get("stdin", "")
            results = SubmissionService.run_code(room_id, question_id, language, code, stdin)
            res = results[0] if results else {"stdout": "", "stderr": "Execution returned no result", "code": 1, "output": ""}
            return _json_response({
                "status": "ok",
                "stdout": res["stdout"],
                "stderr": res["stderr"],
                "code": res["code"],
                "output": res["output"]
            })
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("run_code_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({
            "status": "error",
            "stdout": "",
            "stderr": f"Server error: {e}",
            "code": 1,
            "output": ""
        }, status=500)


@exam_bp.route("/api/exam/room/<room_id>/question/<question_id>/grading-inputs", methods=["POST"])
def api_exam_grading_inputs(room_id: str, question_id: str):
    """Retired: coding submissions are now graded entirely on the server.

    This endpoint used to hand hidden test-case inputs to the browser for
    on-device grading. It is kept only so stale clients get a clear answer.
    """
    return _json_response({
        "status": "error",
        "error": "On-device grading has been retired; submissions are graded on the server.",
    }, status=410)


@exam_bp.route("/api/exam/room/<room_id>/question/<question_id>/custom-verify", methods=["POST"])
@progress_stream
def api_exam_custom_verify(room_id: str, question_id: str):
    """Compare student and reference output for non-empty custom input."""
    try:
        body = request.get_json(force=True, silent=True) or {}
        student_id = str(body.get("studentId") or "")
        stdin = str(body.get("stdin") or "")
        if not student_id:
            return _json_response({"status": "error", "error": "studentId is required"}, status=400)
        if not stdin.strip():
            return _json_response({"status": "error", "error": "Custom input is empty"}, status=400)
        if len(stdin) > 64 * 1024:
            return _json_response({"status": "error", "error": "Custom input is too large"}, status=400)
        _assert_student_account(room_id, student_id)
        if RoomService.get_room_status(room_id).get("roomStatus") != "live":
            return _json_response({"status": "error", "error": "Exam is not live"}, status=403)
        language = str(body.get("language") or "python")
        code = str(body.get("code") or "")
        result = SubmissionService.verify_custom_input(room_id, question_id, language, code, stdin)
        return _json_response({
            "status": "ok",
            "results": [result["student"]],
            "verdict": result["verdict"],
            "expectedOutput": result["expectedOutput"],
            "executionOrigin": "remote",
        })
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e)}, status=400)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except Exception as e:
        log.error("custom_verify_failed", room_id=room_id, question_id=question_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": "Custom verification failed"}, status=500)


@exam_bp.route("/api/exam/room/<room_id>/generate_test_cases", methods=["POST"])
@progress_stream
def api_exam_generate_test_cases(room_id: str):
    log.info("generate_test_cases_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    try:
        body = request.get_json(force=True, silent=True) or {}
        language = body.get("language", "python")
        code = body.get("editorialCode", "")
        inputs = body.get("inputs", [])
        template_type = body.get("templateType", "scratch")
        driver_code = body.get("driverCode", "") or ""
        outputs = SubmissionService.generate_test_cases(language, code, inputs, template_type, driver_code)
        return _json_response({
            "status": "ok",
            "outputs": outputs
        })
    except ValueError as e:
        return _json_response({
            "status": "error",
            "error": str(e)
        }, status=400)
    except Exception as e:
        log.error("generate_test_cases_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)


@exam_bp.route("/api/exam/room/<room_id>", methods=["DELETE"])
def api_exam_delete_room(room_id: str):
    """Permanently delete room and all its data from MongoDB Atlas."""
    log.info("room_delete_requested", room_id=room_id, correlation_id=g.get("correlation_id"))
    body = request.get_json(force=True, silent=True) or {}
    mentor_id = _account_id(body.get("mentorId") or request.args.get("mentorId", ""))
    try:
        RoomService.cleanup_room(room_id, mentor_id, waiting_only=True)
        return _json_response({"status": "ok", "message": "Room and all associated data permanently deleted"})
    except KeyError as e:
        return _json_response({"status": "error", "error": str(e)}, status=404)
    except PermissionError as e:
        return _json_response({"status": "error", "error": str(e)}, status=403)
    except ValueError as e:
        return _json_response({"status": "error", "error": str(e), "code": "STARTED"}, status=409)
    except Exception as e:
        log.error("room_delete_failed", room_id=room_id, error=str(e), correlation_id=g.get("correlation_id"))
        return _json_response({"status": "error", "error": str(e)}, status=500)
