"""Secure operational admin APIs for CodeLeaf.

The admin identity is deliberately separate from application users. Credentials
are supplied through server-only environment variables and the authenticated
admin session is persisted server-side in the auth database. Endpoints never
return password hashes or session tokens. Exam answers, student code and job
inputs are shown to administrators on purpose: the portal is the place to
inspect everything that happens on the platform.
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import hmac
from datetime import datetime, timezone
from functools import wraps

from bson import ObjectId
from bson.errors import InvalidId
from flask import Blueprint, jsonify, request, session, g
from werkzeug.security import check_password_hash

from services.shared.redis_client import get_auth_db, get_exam_db
from services.shared.pagination import encode_cursor, decode_cursor
from services.shared.rate_limit import make_rate_limiter
from services.meeting.meeting_service import MeetingService
from services.exam.media_service import QuestionMediaService
from services.exam.room_service import RoomService
from utils.logger import get_logger, bind_component


admin_bp = Blueprint("admin_bp", __name__)
log = bind_component(get_logger(__name__), "admin_api")
_login_limiter = make_rate_limiter()
_ADMIN_SESSION_TTL = max(900, int(os.getenv("ADMIN_SESSION_TTL_SECONDS", "28800")))


def _now():
    return datetime.now(timezone.utc)


def _json(value):
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(k): _json(v) for k, v in value.items() if k not in {"passwordHash", "token", "tokenHash", "hostToken"}}
    if isinstance(value, list):
        return [_json(v) for v in value]
    if isinstance(value, (set, tuple)):
        return [_json(v) for v in value]
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, bytes):
        return f"<{len(value)} bytes>"
    return str(value)


def _admin_configured():
    return bool(os.getenv("ADMIN_EMAIL", "").strip() and os.getenv("ADMIN_PASSWORD_HASH", "").strip())


def _session_digest(token):
    return hashlib.sha256(str(token).encode()).hexdigest()


def _audit(action, target="", outcome="success", metadata=None):
    db = get_auth_db()
    if db is None:
        return
    admin = session.get("admin_identity") or {}
    try:
        db.admin_audit_events.insert_one({
            "adminEmail": admin.get("email", "unknown"),
            "role": admin.get("role", "unknown"),
            "action": action,
            "target": str(target or "")[:200],
            "outcome": outcome,
            "metadata": _json(metadata or {}),
            "correlationId": g.get("correlation_id"),
            "createdAt": _now(),
        })
    except Exception as exc:
        log.warning("admin_audit_write_failed", error=str(exc), action=action)


def _current_admin():
    raw = session.get("admin_session")
    if not raw:
        return None
    db = get_auth_db()
    if db is None:
        return None
    record = db.admin_sessions.find_one({"_id": _session_digest(raw), "expiresAt": {"$gt": _now()}})
    if not record:
        session.pop("admin_session", None)
        session.pop("admin_identity", None)
        return None
    identity = session.get("admin_identity") or {"email": record.get("email"), "role": record.get("role", "super_admin")}
    db.admin_sessions.update_one({"_id": record["_id"]}, {"$set": {"lastSeenAt": _now()}})
    return identity


def _require_admin(*roles):
    allowed = set(roles or ("super_admin", "operations_admin", "support_admin", "auditor"))

    def decorator(fn):
        @wraps(fn)
        def wrapped(*args, **kwargs):
            admin = _current_admin()
            if not admin:
                return jsonify({"error": "Administrator authentication required", "code": "ADMIN_AUTH_REQUIRED"}), 401
            if admin.get("role") not in allowed:
                return jsonify({"error": "Administrator permission denied", "code": "ADMIN_FORBIDDEN"}), 403
            if request.method not in {"GET", "HEAD", "OPTIONS"}:
                expected = session.get("admin_csrf") or ""
                supplied = request.headers.get("X-CSRF-Token", "")
                if not expected or not supplied or not hmac.compare_digest(str(expected), str(supplied)):
                    return jsonify({"error": "Administrator CSRF validation failed", "code": "ADMIN_CSRF_FAILED"}), 403
            g.admin = admin
            return fn(*args, **kwargs)
        return wrapped
    return decorator


def _limit():
    try:
        return max(1, min(int(request.args.get("limit", 25)), 100))
    except (TypeError, ValueError):
        return 25


def _page(rows, limit, cursor_field="id"):
    items = list(rows)
    has_more = len(items) > limit
    items = items[:limit]
    next_cursor = encode_cursor({cursor_field: items[-1].get(cursor_field)}) if has_more and items else None
    return {"items": items, "meta": {"limit": limit, "hasMore": has_more, "nextCursor": next_cursor}}


def _rooms_collection():
    db = get_exam_db()
    return db[os.getenv("EXAM_ROOM_COLLECTION", "rooms")] if db is not None else None


def _jobs_collection():
    db = get_exam_db()
    return db[os.getenv("EXECUTION_JOB_COLLECTION", "execution_jobs")] if db is not None else None


@admin_bp.post("/api/admin/auth/login")
def admin_login():
    body = request.get_json(silent=True) or {}
    email = str(body.get("email") or "").strip().lower()
    password = str(body.get("password") or "")
    ip = request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip()
    allowed, _, retry = _login_limiter.check(f"admin-login:{ip}:{email}", max_requests=6, window_seconds=300)
    if not allowed:
        response = jsonify({"error": "Too many administrator login attempts. Try again later."})
        response.status_code = 429
        response.headers["Retry-After"] = str(retry)
        return response
    if not _admin_configured():
        return jsonify({"error": "Admin credentials are not configured on the server."}), 503
    configured_email = os.getenv("ADMIN_EMAIL", "").strip().lower()
    password_hash = os.getenv("ADMIN_PASSWORD_HASH", "").strip()
    if email != configured_email or not check_password_hash(password_hash, password):
        _audit("admin_login", email, "failed")
        return jsonify({"error": "Invalid administrator credentials."}), 401
    db = get_auth_db()
    if db is None:
        return jsonify({"error": "Authentication database is unavailable."}), 503
    token = secrets.token_urlsafe(48)
    role = os.getenv("ADMIN_ROLE", "super_admin").strip().lower() or "super_admin"
    now = _now()
    db.admin_sessions.create_index("expiresAt", expireAfterSeconds=0)
    db.admin_audit_events.create_index("createdAt")
    db.admin_sessions.insert_one({"_id": _session_digest(token), "email": configured_email, "role": role,
                                  "createdAt": now, "lastSeenAt": now,
                                  "expiresAt": now.fromtimestamp(now.timestamp() + _ADMIN_SESSION_TTL, tz=timezone.utc)})
    # Keep the ordinary CodeLeaf auth session intact. Admin authentication is
    # a separate identity and must not sign the user out of the workspace.
    session.pop("admin_session", None)
    session.pop("admin_identity", None)
    session.pop("admin_csrf", None)
    session["admin_session"] = token
    session["admin_identity"] = {"email": configured_email, "role": role}
    session["admin_csrf"] = secrets.token_urlsafe(32)
    session.permanent = True
    _audit("admin_login", configured_email)
    return jsonify({"authenticated": True, "admin": {"email": configured_email, "role": role}, "csrfToken": session["admin_csrf"]})


@admin_bp.get("/api/admin/auth/me")
@_require_admin()
def admin_me():
    return jsonify({"authenticated": True, "admin": g.admin, "csrfToken": session.get("admin_csrf")})


@admin_bp.post("/api/admin/auth/logout")
@_require_admin()
def admin_logout():
    raw = session.pop("admin_session", None)
    if raw:
        db = get_auth_db()
        if db is not None:
            db.admin_sessions.delete_one({"_id": _session_digest(raw)})
    _audit("admin_logout")
    # Do not clear the normal student/mentor auth session when the admin
    # console is signed out.
    session.pop("admin_identity", None)
    session.pop("admin_csrf", None)
    return jsonify({"authenticated": False})



# ── Helpers for the portal ───────────────────────────────────────────────────

def _loads(value, default):
    if value is None or value == "":
        return default
    if isinstance(value, (dict, list)):
        return value
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return default
    return parsed if isinstance(parsed, type(default)) else default


def _members_collection():
    rooms = _rooms_collection()
    if rooms is None:
        return None
    from services.shared.redis_client import MEMBERS_COLLECTION
    return rooms.database[MEMBERS_COLLECTION]


def _meetings_collection():
    db = get_exam_db()
    return db["meeting_rooms"] if db is not None else None


def _safe_call(fn, default=None):
    try:
        return fn()
    except Exception as exc:
        log.warning("admin_source_failed", source=getattr(fn, "__name__", "call"), error=str(exc)[:200])
        return default


def _queue():
    from services.execution import mongo_queue
    return mongo_queue


LIVE_EXAM = ("live", "started", "running")


def _page_size(default=50, maximum=200):
    try:
        return max(1, min(int(request.args.get("limit", default)), maximum))
    except (TypeError, ValueError):
        return default


def _before_datetime():
    raw = str(request.args.get("before") or "").strip()
    if not raw:
        return None
    try:
        value = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _object_id(value):
    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError):
        return None


def _online_cutoff(minutes=5):
    return datetime.fromtimestamp(_now().timestamp() - minutes * 60, tz=timezone.utc)


# ── Live overview (polled every few seconds) ────────────────────────────────

@admin_bp.get("/api/admin/live")
@_require_admin()
def admin_live():
    from services.shared import request_metrics

    try:
        window = max(5, min(int(request.args.get("window", 15)), 240))
    except (TypeError, ValueError):
        window = 15
    auth = get_auth_db()
    rooms = _rooms_collection()
    members = _members_collection()
    meetings = _meetings_collection()
    counts = {
        "users": _safe_call(lambda: auth.users.count_documents({})) if auth is not None else None,
        "activeSessions": _safe_call(lambda: auth.sessions.count_documents({"expiresAt": {"$gt": _now()}})) if auth is not None else None,
        "onlineUsers": _safe_call(lambda: len(auth.sessions.distinct("userId", {"lastSeenAt": {"$gt": _online_cutoff()}}))) if auth is not None else None,
        "newUsers24h": _safe_call(lambda: auth.users.count_documents({"createdAt": {"$gt": _online_cutoff(24 * 60)}})) if auth is not None else None,
        "examRooms": _safe_call(lambda: rooms.count_documents({})) if rooms is not None else None,
        "liveExams": _safe_call(lambda: rooms.count_documents({"status": {"$in": list(LIVE_EXAM)}})) if rooms is not None else None,
        "waitingExams": _safe_call(lambda: rooms.count_documents({"status": "waiting"})) if rooms is not None else None,
        "examParticipants": _safe_call(lambda: members.count_documents({"participant": {"$exists": True}})) if members is not None else None,
        "openMeetings": _safe_call(lambda: meetings.count_documents({"isOpen": True})) if meetings is not None else None,
    }
    if meetings is not None:
        counts["meetingParticipants"] = _safe_call(lambda: sum(len(m.get("participants") or {}) for m in meetings.find({"isOpen": True}, {"participants": 1})), 0)
    queue = _safe_call(lambda: _queue().stats(window), {}) or {}
    return jsonify(_json({
        "counts": counts,
        "requests": _safe_call(lambda: request_metrics.summary(window), {"available": False}),
        "queue": queue,
        "process": request_metrics.process_snapshot(),
        "instances": _safe_call(request_metrics.instances, []),
        "asOf": _now(),
    }))


# ── Users ────────────────────────────────────────────────────────────────────

@admin_bp.get("/api/admin/users")
@_require_admin()
def admin_users():
    db = get_auth_db()
    if db is None:
        return jsonify({"error": "Authentication database unavailable", "items": [], "meta": {"sourceStatus": "unavailable"}}), 503
    try:
        limit = max(1, min(int(request.args.get("limit", 50)), 500))
    except (TypeError, ValueError):
        limit = 50
    query = {}
    search = str(request.args.get("q") or "").strip()[:80]
    if search:
        import re
        pattern = re.compile(re.escape(search), re.IGNORECASE)
        query["$or"] = [{"email": pattern}, {"name": pattern}, {"college": pattern}, {"phone": pattern}]
    status = str(request.args.get("status") or "").strip()
    if status:
        query["status"] = status
    cursor = request.args.get("cursor")
    if cursor:
        oid = _object_id((decode_cursor(cursor) or {}).get("id"))
        if oid is None:
            return jsonify({"error": "Invalid pagination cursor"}), 400
        query["_id"] = {"$lt": oid}
    docs = list(db.users.find(query, {"passwordHash": 0}).sort("_id", -1).limit(limit + 1))
    ids = [d["_id"] for d in docs]
    sessions = {}
    for row in db.sessions.aggregate([
        {"$match": {"userId": {"$in": ids}, "expiresAt": {"$gt": _now()}}},
        {"$group": {"_id": "$userId", "n": {"$sum": 1}, "lastSeen": {"$max": "$lastSeenAt"}}},
    ]):
        sessions[row["_id"]] = row
    failed = {}
    exam = get_exam_db()
    if exam is not None:
        since = datetime.fromtimestamp(_now().timestamp() - 7 * 86400, tz=timezone.utc)
        for row in _safe_call(lambda: list(exam["request_log"].aggregate([
            {"$match": {"userId": {"$in": [str(i) for i in ids]}, "at": {"$gte": since}}},
            {"$group": {"_id": "$userId", "requests": {"$sum": 1},
                        "failed": {"$sum": {"$cond": [{"$gte": ["$status", 400]}, 1, 0]}}, "last": {"$max": "$at"}}},
        ])), []):
            failed[row["_id"]] = row
    items = []
    online_cutoff = _online_cutoff()
    for doc in docs:
        item = _json(doc)
        item["id"] = item.pop("_id", "")
        sess = sessions.get(doc["_id"]) or {}
        last_seen = sess.get("lastSeen")
        if last_seen is not None and last_seen.tzinfo is None:
            last_seen = last_seen.replace(tzinfo=timezone.utc)
        item["activeSessions"] = sess.get("n", 0)
        item["lastSeenAt"] = _json(last_seen)
        item["online"] = bool(last_seen and last_seen > online_cutoff)
        stats = failed.get(item["id"]) or {}
        item["requests7d"] = stats.get("requests", 0)
        item["failed7d"] = stats.get("failed", 0)
        item["lastRequestAt"] = _json(stats.get("last"))
        items.append(item)
    total = _safe_call(lambda: db.users.count_documents(query if not cursor else {k: v for k, v in query.items() if k != "_id"}))
    page = _page(items, limit)
    page["meta"]["total"] = total
    return jsonify(page)


@admin_bp.get("/api/admin/users/<user_id>")
@_require_admin()
def admin_user_detail(user_id):
    from services.shared import request_metrics

    db = get_auth_db()
    object_id = _object_id(user_id)
    doc = db.users.find_one({"_id": object_id}, {"passwordHash": 0}) if db is not None and object_id else None
    if not doc:
        return jsonify({"error": "User not found"}), 404
    sessions = list(db.sessions.find({"userId": object_id}, {"_id": 0}).sort("lastSeenAt", -1).limit(50))
    identities = list(db.identities.find({"userId": object_id}, {"_id": 0, "accessToken": 0, "refreshToken": 0, "token": 0}).limit(20))
    events = list(db.auth_events.find({"$or": [{"email": doc.get("email")}, {"userId": object_id}]},
                                      {"_id": 0, "token": 0, "password": 0}).sort("createdAt", -1).limit(100))
    rooms = _rooms_collection()
    members = _members_collection()
    meetings = _meetings_collection()
    hosted = []
    if rooms is not None:
        hosted = [{"id": r["_id"], "title": r.get("title"), "status": r.get("status"), "createdAt": r.get("createdAt"),
                   "startedAt": r.get("startedAt"), "endedAt": r.get("endedAt")}
                  for r in rooms.find({"mentorId": user_id}, {"title": 1, "status": 1, "createdAt": 1, "startedAt": 1, "endedAt": 1}).sort("createdAt", -1).limit(100)]
    joined = []
    if members is not None:
        for m in members.find({"accountId": user_id}, {"room": 1, "roomId": 1, "sid": 1, "participant": 1, "scoreRaw": 1,
                                                       "subAnswered": 1, "subCorrect": 1, "kicked": 1}).limit(200):
            participant = _loads(m.get("participant"), {})
            joined.append({"roomId": m.get("roomId") or m.get("room"), "studentId": m.get("sid"), "name": participant.get("name"),
                           "rollNo": participant.get("rollNo"), "score": m.get("scoreRaw"), "answered": m.get("subAnswered"),
                           "correct": m.get("subCorrect"), "finished": participant.get("finished"), "kicked": bool(m.get("kicked")),
                           "joinedAt": participant.get("joinedAt")})
    meeting_rows = []
    if meetings is not None:
        meeting_rows = [{"id": m.get("roomId") or m["_id"], "title": m.get("roomTitle"), "isOpen": m.get("isOpen"),
                         "createdAt": m.get("createdAt"), "endedAt": m.get("endedAt")}
                        for m in meetings.find({"ownerAccountId": user_id}, {"roomTitle": 1, "roomId": 1, "isOpen": 1, "createdAt": 1, "endedAt": 1}).limit(100)]
    jobs = _safe_call(lambda: _queue().recent_jobs(100, owner=f"user:{user_id}"), [])
    activity = _safe_call(lambda: request_metrics.user_activity(user_id), {})
    return jsonify(_json({
        "user": doc, "sessions": sessions, "identities": identities, "authEvents": events,
        "examsHosted": hosted, "examsJoined": joined, "meetingsHosted": meeting_rows,
        "jobs": jobs, "activity": activity,
        "activeSessions": sum(1 for s in sessions if s.get("expiresAt") and _json(s["expiresAt"]) > _now().isoformat()[:19]),
    }))


@admin_bp.post("/api/admin/users/<user_id>/sign-out")
@_require_admin("super_admin", "operations_admin")
def admin_sign_out_user(user_id):
    db = get_auth_db()
    object_id = _object_id(user_id)
    if db is None or object_id is None:
        return jsonify({"error": "User not found"}), 404
    removed = db.sessions.delete_many({"userId": object_id}).deleted_count
    _audit("admin_sign_out_user", user_id, metadata={"sessions": removed})
    return jsonify({"signedOut": True, "sessions": removed})


@admin_bp.post("/api/admin/users/<user_id>/status")
@_require_admin("super_admin", "operations_admin")
def admin_set_user_status(user_id):
    db = get_auth_db()
    object_id = _object_id(user_id)
    status = str((request.get_json(silent=True) or {}).get("status") or "")
    if status not in {"active", "suspended"}:
        return jsonify({"error": "status must be active or suspended"}), 400
    if db is None or object_id is None or not db.users.update_one({"_id": object_id}, {"$set": {"status": status}}).matched_count:
        return jsonify({"error": "User not found"}), 404
    if status == "suspended":
        db.sessions.delete_many({"userId": object_id})
    _audit("admin_set_user_status", user_id, metadata={"status": status})
    return jsonify({"userId": user_id, "status": status})


@admin_bp.delete("/api/admin/users/<user_id>")
@_require_admin("super_admin", "operations_admin")
def admin_delete_user(user_id):
    db = get_auth_db()
    object_id = _object_id(user_id)
    if db is None or object_id is None:
        return jsonify({"error": "User not found"}), 404
    user = db.users.find_one({"_id": object_id}, {"email": 1})
    if not user:
        return jsonify({"error": "User not found"}), 404
    db.users.delete_one({"_id": object_id})
    for collection in (db.sessions, db.identities, db.email_otps, db.password_resets):
        collection.delete_many({"userId": object_id})
    if user.get("email"):
        db.pending_signups.delete_many({"email": user["email"]})
    _audit("admin_delete_user", user_id)
    return jsonify({"deleted": True, "userId": user_id})


# ── Exam rooms ───────────────────────────────────────────────────────────────

def _user_names(ids):
    db = get_auth_db()
    oids = [o for o in (_object_id(i) for i in set(ids) if i) if o]
    if db is None or not oids:
        return {}
    return {str(u["_id"]): {"name": u.get("name"), "email": u.get("email")}
            for u in db.users.find({"_id": {"$in": oids}}, {"name": 1, "email": 1})}


@admin_bp.get("/api/admin/exams")
@_require_admin()
def admin_exams():
    rooms = _rooms_collection()
    if rooms is None:
        return jsonify({"items": [], "meta": {"sourceStatus": "unavailable"}}), 503
    status = str(request.args.get("status") or "").strip()
    query = {}
    if status == "active":
        query = {"status": {"$in": list(LIVE_EXAM) + ["waiting"]}}
    elif status:
        query = {"status": status}
    limit = _page_size(50, 200)
    before = str(request.args.get("before") or "")
    if before:
        query = {"$and": [query, {"createdAt": {"$lt": before}}]} if query else {"createdAt": {"$lt": before}}
    docs = list(rooms.find(query, {"title": 1, "status": 1, "mentorId": 1, "createdAt": 1, "startedAt": 1, "endedAt": 1,
                                   "duration": 1, "questions": 1, "fullscreenMode": 1, "blockCopyPaste": 1, "scheduledStart": 1,
                                   "capacity": 1, "maxStudents": 1}).sort("createdAt", -1).limit(limit + 1))
    has_more = len(docs) > limit
    docs = docs[:limit]
    members = _members_collection()
    stats = {}
    if members is not None and docs:
        for m in members.find({"room": {"$in": [d["_id"] for d in docs]}}, {"room": 1, "participant": 1, "subAnswered": 1, "kicked": 1}):
            row = stats.setdefault(m.get("room"), {"students": 0, "answered": 0, "kicked": 0})
            row["students"] += 1 if m.get("participant") is not None else 0
            try:
                row["answered"] += int(m.get("subAnswered") or 0)
            except (TypeError, ValueError):
                pass
            row["kicked"] += 1 if m.get("kicked") else 0
    mentors = _user_names(d.get("mentorId") for d in docs)
    from services.shared.redis_client import count_members
    items = []
    for doc in docs:
        room_id = str(doc["_id"])
        questions = _loads(doc.get("questions"), [])
        row = stats.get(room_id) or {}
        items.append({
            "id": room_id, "title": doc.get("title", "Untitled"), "status": doc.get("status", "unknown"),
            "mentorId": doc.get("mentorId", ""), "mentor": mentors.get(str(doc.get("mentorId") or ""), {}),
            "createdAt": doc.get("createdAt"), "startedAt": doc.get("startedAt"), "endedAt": doc.get("endedAt"),
            "scheduledStart": doc.get("scheduledStart"), "duration": doc.get("duration"),
            "questionCount": len(questions), "questionTypes": sorted({str(q.get("type")) for q in questions if isinstance(q, dict)}),
            "participantCount": row.get("students") if row else _safe_call(lambda: count_members(room_id), 0),
            "submissions": row.get("answered", 0), "kicked": row.get("kicked", 0),
            "fullscreenMode": doc.get("fullscreenMode") in ("1", 1, True), "blockCopyPaste": doc.get("blockCopyPaste") in ("1", 1, True),
        })
    next_before = str(docs[-1].get("createdAt") or "") if has_more and docs else None
    return jsonify(_json({"items": items, "meta": {"count": len(items), "hasMore": has_more, "nextBefore": next_before, "asOf": _now()}}))


@admin_bp.get("/api/admin/exams/<room_id>")
@_require_admin()
def admin_exam_detail(room_id):
    from services.shared.redis_client import list_member_rows

    rooms = _rooms_collection()
    room_key = room_id.strip().upper()
    doc = rooms.find_one({"_id": room_key}) if rooms is not None else None
    if not doc:
        return jsonify({"error": "Exam room not found"}), 404
    questions = _loads(doc.get("questions"), [])
    question_titles = {str(q.get("id")): q.get("title") or q.get("name") or q.get("id") for q in questions if isinstance(q, dict)}
    # All students in compact form (no answers) for counts and ordering; the
    # answers and code are loaded only for the page being viewed.
    everyone = []
    for member in list_member_rows(room_key, include_submissions=False):
        parsed = _loads(member.get("participant"), {})
        if not parsed and member.get("participant") is None:
            continue
        everyone.append({
            "studentId": member["sid"], **_json(parsed),
            "score": member.get("scoreRaw", member.get("score")), "answered": member.get("subAnswered"),
            "correct": member.get("subCorrect"), "lastSubmissionAt": member.get("subLast"),
            "kicked": _loads(member.get("kicked"), member.get("kicked")) or None,
        })
    everyone.sort(key=lambda p: -(float(p.get("score") or 0)))
    search = str(request.args.get("q") or "").strip().lower()
    listed = [p for p in everyone if not search or search in str(p.get("name", "")).lower() or search in str(p.get("rollNo", "")).lower()]
    page_size = _page_size(25, 100)
    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    participants = listed[(page - 1) * page_size: page * page_size]
    members = _members_collection()
    answers = {}
    if members is not None and participants:
        for row in members.find({"room": room_key, "sid": {"$in": [p["studentId"] for p in participants]}}, {"sid": 1, "submissions": 1}):
            answers[row["sid"]] = _loads(row.get("submissions"), {})
    for p in participants:
        normalized = []
        for question_id, submission in (answers.get(p["studentId"]) or {}).items():
            entry = _loads(submission, {"raw": str(submission)}) if not isinstance(submission, dict) else submission
            normalized.append({"questionId": question_id, "questionTitle": question_titles.get(str(question_id), question_id), **_json(entry)})
        p["submissions"] = normalized
        p["submissionCount"] = len(normalized)
    datasets = _loads(doc.get("datasets"), [])
    dataset_rows = []
    for ds in datasets if isinstance(datasets, list) else []:
        ds_id = ds.get("id") if isinstance(ds, dict) else ds
        raw_docs = doc.get(f"dataset_docs:{ds_id}")
        docs_list = _loads(raw_docs, [])
        meta = _loads(doc.get(f"dataset_meta:{ds_id}"), {})
        dataset_rows.append({**(ds if isinstance(ds, dict) else {"id": ds_id}), "meta": _json(meta),
                             "docCount": len(docs_list), "sample": _json(docs_list[:20])})
    db = get_exam_db()
    from services.exam.media_service import QuestionMediaService
    media = []
    if db is not None:
        for m in db[QuestionMediaService.META_COLLECTION].find({"roomId": room_key}).sort("createdAt", 1):
            media.append({"id": str(m["_id"]), "questionId": m.get("questionId"), "questionTitle": question_titles.get(str(m.get("questionId")), m.get("questionId")),
                          "filename": m.get("filename"), "contentType": m.get("contentType"), "size": m.get("size"),
                          "createdAt": m.get("createdAt"), "url": f"/api/admin/exams/{room_key}/media/{m['_id']}"})
    jobs = _safe_call(lambda: _queue().recent_jobs(100, room_id=room_key), [])
    mentor = _user_names([doc.get("mentorId")]).get(str(doc.get("mentorId") or ""), {})
    hidden = {"questions", "datasets", "hostToken"}
    room = {k: v for k, v in doc.items() if k not in hidden and not str(k).startswith(
        ("participant:", "submissions:", "q_answer:", "dataset_docs:", "dataset_meta:", "score:", "kicked:"))}
    room["paperAudit"] = _loads(doc.get("paperAudit"), [])
    answers = {str(k)[len("q_answer:"):]: _loads(v, v) for k, v in doc.items() if str(k).startswith("q_answer:")}
    return jsonify(_json({
        "room": room, "mentor": mentor, "questions": questions, "frozenAnswers": answers,
        "participants": participants,
        "participantPage": {"page": page, "pageSize": page_size, "total": len(listed), "pages": max(1, -(-len(listed) // page_size))},
        "datasets": dataset_rows, "media": media, "jobs": jobs,
        "telemetry": {
            "participants": len(everyone),
            "submissionCount": sum(int(p.get("answered") or 0) for p in everyone),
            "finished": sum(1 for p in everyone if p.get("finished")),
            "kicked": sum(1 for p in everyone if p.get("kicked")),
            "flagged": sum(1 for p in everyone if (p.get("fullscreenExits") or 0) + (p.get("copyPasteAttempts") or 0) > 0),
            "fullscreenExits": sum(int(p.get("fullscreenExits") or 0) for p in everyone),
            "copyPasteAttempts": sum(int(p.get("copyPasteAttempts") or 0) for p in everyone),
            "averageScore": round(sum(float(p.get("score") or 0) for p in everyone) / len(everyone), 2) if everyone else None,
        },
    }))


@admin_bp.get("/api/admin/exams/<room_id>/media/<media_id>")
@_require_admin()
def admin_exam_media(room_id, media_id):
    from flask import Response
    from services.exam.media_service import QuestionMediaService
    try:
        meta, stream = QuestionMediaService.get(room_id.strip().upper(), media_id)
    except KeyError:
        return jsonify({"error": "Media not found"}), 404
    return Response(stream.read(), mimetype=meta.get("contentType") or "application/octet-stream",
                    headers={"Content-Disposition": f'inline; filename="{meta.get("filename") or "media"}"', "Cache-Control": "private, max-age=300"})


@admin_bp.post("/api/admin/exams/<room_id>/complete")
@_require_admin("super_admin", "operations_admin")
def admin_complete_exam(room_id):
    rooms = _rooms_collection()
    room_key = room_id.strip().upper()
    if rooms is None:
        return jsonify({"error": "Exam database unavailable"}), 503
    result = rooms.update_one({"_id": room_key}, {"$set": {"status": "ended", "endedAt": _now().isoformat()}})
    if not result.matched_count:
        return jsonify({"error": "Exam room not found"}), 404
    _audit("admin_complete_exam", room_key)
    return jsonify({"completed": True, "roomId": room_key})


@admin_bp.delete("/api/admin/exams/<room_id>")
@_require_admin("super_admin", "operations_admin")
def admin_delete_exam(room_id):
    """Permanently remove an exam and its room-scoped media."""
    rooms = _rooms_collection()
    room_key = room_id.strip().upper()
    if rooms is None:
        return jsonify({"error": "Exam database unavailable"}), 503
    room = rooms.find_one({"_id": room_key}, {"mentorId": 1, "title": 1})
    if not room:
        return jsonify({"error": "Exam room not found"}), 404
    try:
        RoomService.purge_room(room_key)
    except Exception as exc:
        log.warning("admin_exam_purge_failed", room_id=room_key, error=str(exc))
        return jsonify({"error": "Could not remove all of the exam's data; try again"}), 500
    _audit("admin_delete_exam", room_key, metadata={"title": room.get("title", "")})
    return jsonify({"deleted": True, "roomId": room_key})


# ── Meetings ─────────────────────────────────────────────────────────────────

@admin_bp.get("/api/admin/meetings")
@_require_admin()
def admin_meetings():
    collection = _meetings_collection()
    if collection is None:
        return jsonify({"items": [], "meta": {"sourceStatus": "unavailable"}}), 503
    status = str(request.args.get("status") or "")
    query = {"isOpen": True} if status == "open" else ({"isOpen": False} if status == "closed" else {})
    limit = _page_size(50, 200)
    before = str(request.args.get("before") or "")
    if before:
        query = {**query, "activeAt": {"$lt": before}}
    docs = list(collection.find(query, {"events": 0}).sort("activeAt", -1).limit(limit + 1))
    has_more = len(docs) > limit
    docs = docs[:limit]
    owners = _user_names(d.get("ownerAccountId") for d in docs)
    items = []
    for doc in docs:
        participants = doc.get("participants") or {}
        items.append({"id": str(doc.get("roomId") or doc.get("_id")), "title": doc.get("roomTitle", "CodeLeaf Meeting"),
                      "hostName": doc.get("hostName", ""), "ownerAccountId": doc.get("ownerAccountId", ""),
                      "owner": owners.get(str(doc.get("ownerAccountId") or ""), {}), "isOpen": bool(doc.get("isOpen")),
                      "createdAt": doc.get("createdAt"), "activeAt": doc.get("activeAt"), "endedAt": doc.get("endedAt"),
                      "participantCount": len(participants),
                      "participants": [{"peerId": k, **_json(v)} for k, v in participants.items()] if isinstance(participants, dict) else []})
    next_before = str(docs[-1].get("activeAt") or "") if has_more and docs else None
    return jsonify(_json({"items": items, "meta": {"count": len(items), "hasMore": has_more, "nextBefore": next_before, "asOf": _now()}}))


@admin_bp.get("/api/admin/meetings/<room_id>")
@_require_admin()
def admin_meeting_detail(room_id):
    collection = _meetings_collection()
    room_key = room_id.strip().upper()
    room = collection.find_one({"$or": [{"_id": room_key}, {"roomId": room_key}]}) if collection is not None else None
    if not room:
        return jsonify({"error": "Meeting room not found"}), 404
    room.pop("hostToken", None)
    participants = room.get("participants") or {}
    owner = _user_names([room.get("ownerAccountId")]).get(str(room.get("ownerAccountId") or ""), {})
    accounts = _user_names([(p or {}).get("accountId") for p in participants.values()] if isinstance(participants, dict) else [])
    rows = []
    if isinstance(participants, dict):
        for peer, value in participants.items():
            value = value or {}
            rows.append({"peerId": peer, **_json(value), "account": accounts.get(str(value.get("accountId") or ""), {})})
    events = room.get("events") or []
    return jsonify(_json({"room": {k: v for k, v in room.items() if k not in {"participants", "events"}},
                          "owner": owner, "participants": rows, "events": events[-500:] if isinstance(events, list) else events}))


@admin_bp.post("/api/admin/meetings/<room_id>/complete")
@_require_admin("super_admin", "operations_admin")
def admin_complete_meeting(room_id):
    collection = _meetings_collection()
    room_key = room_id.strip().upper()
    if collection is None:
        return jsonify({"error": "Meeting database unavailable"}), 503
    result = collection.update_one({"$or": [{"_id": room_key}, {"roomId": room_key}]}, {"$set": {"isOpen": False, "endedAt": _now().isoformat()}})
    if not result.matched_count:
        return jsonify({"error": "Meeting room not found"}), 404
    MeetingService._rooms.pop(room_key, None)
    _audit("admin_complete_meeting", room_key)
    return jsonify({"completed": True, "roomId": room_key})


@admin_bp.delete("/api/admin/meetings/<room_id>")
@_require_admin("super_admin", "operations_admin")
def admin_delete_meeting(room_id):
    collection = _meetings_collection()
    room_key = room_id.strip().upper()
    if collection is None:
        return jsonify({"error": "Meeting database unavailable"}), 503
    room = collection.find_one({"$or": [{"_id": room_key}, {"roomId": room_key}]}, {"roomTitle": 1})
    if not room:
        return jsonify({"error": "Meeting room not found"}), 404
    collection.delete_one({"_id": room.get("_id")})
    MeetingService._rooms.pop(room_key, None)
    _audit("admin_delete_meeting", room_key, metadata={"title": room.get("roomTitle", "")})
    return jsonify({"deleted": True, "roomId": room_key})


# ── Execution queue ──────────────────────────────────────────────────────────

@admin_bp.get("/api/admin/queue")
@_require_admin()
def admin_queue():
    q = _queue()
    status = str(request.args.get("status") or "") or None
    try:
        window = max(5, min(int(request.args.get("window", 60)), 1440))
    except (TypeError, ValueError):
        window = 60
    try:
        limit = _page_size(50, 200)
        page = q.recent_jobs(limit + 1, status, before=_before_datetime())
        has_more = len(page) > limit
        page = page[:limit]
        next_before = _json(page[-1]["createdAt"]) if has_more and page else None
        return jsonify(_json({"stats": q.stats(window), "jobs": page, "hasMore": has_more, "nextBefore": next_before, "enabled": q.enabled(),
                              "handlers": sorted(q.HANDLERS), "asOf": _now()}))
    except q.QueueUnavailable as exc:
        return jsonify({"error": str(exc)}), 503


@admin_bp.get("/api/admin/jobs/<job_id>")
@_require_admin()
def admin_job_detail(job_id):
    from bson import json_util
    job = _safe_call(lambda: _queue().get_job(job_id))
    if not job:
        return jsonify({"error": "Job not found"}), 404
    result = None
    if job.get("resultJson"):
        try:
            result = json_util.loads(job.pop("resultJson"))
        except ValueError:
            result = None
    return jsonify(_json({"job": job, "result": result}))


@admin_bp.get("/api/admin/queue/settings")
@_require_admin()
def admin_queue_settings():
    return jsonify(_json({"settings": _queue().settings(), "limits": _queue().SETTING_LIMITS}))


@admin_bp.post("/api/admin/queue/settings")
@_require_admin("super_admin", "operations_admin")
def admin_queue_settings_update():
    body = request.get_json(silent=True) or {}
    try:
        updated = _queue().update_settings(body, by=g.admin.get("email", ""))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    _audit("admin_queue_settings", metadata=body)
    return jsonify(_json({"settings": updated}))


@admin_bp.get("/api/admin/rate-limits")
@_require_admin()
def admin_rate_limits():
    from services.shared import token_bucket
    db = get_exam_db()
    blocked = []
    if db is not None:
        since = datetime.fromtimestamp(_now().timestamp() - 3600, tz=timezone.utc)
        blocked = _safe_call(lambda: list(db["request_log"].aggregate([
            {"$match": {"status": 429, "at": {"$gte": since}}},
            {"$group": {"_id": {"user": "$userId", "route": "$route"}, "email": {"$last": "$email"},
                        "count": {"$sum": 1}, "last": {"$max": "$at"}}},
            {"$sort": {"count": -1}}, {"$limit": 50}])), [])
    return jsonify(_json({**token_bucket.snapshot(), "limits": token_bucket.LIMITS,
                          "blockedLastHour": [{"userId": (b["_id"] or {}).get("user") or "", "route": (b["_id"] or {}).get("route"),
                                               "email": b.get("email") or "", "count": b["count"], "last": b.get("last")} for b in blocked]}))


@admin_bp.post("/api/admin/rate-limits")
@_require_admin("super_admin", "operations_admin")
def admin_rate_limits_update():
    from services.shared import token_bucket
    body = request.get_json(silent=True) or {}
    try:
        result = token_bucket.update_settings(body, by=g.admin.get("email", ""))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    _audit("admin_rate_limits", metadata=body)
    return jsonify(_json(result))


@admin_bp.post("/api/admin/queue/drain")
@_require_admin("super_admin", "operations_admin")
def admin_queue_drain():
    ran = _queue().drain()
    _audit("admin_queue_drain", metadata={"ran": ran})
    return jsonify({"ran": ran})


@admin_bp.post("/api/admin/jobs/<job_id>/retry")
@_require_admin("super_admin", "operations_admin")
def admin_job_retry(job_id):
    q = _queue()
    result = q.jobs().update_one({"_id": job_id, "status": {"$in": [q.FAILED, q.SUPERSEDED]}},
                                 {"$set": {"status": q.QUEUED, "attempts": 0, "availableAt": _now(), "leaseUntil": _now()},
                                  "$unset": {"error": "", "errorKind": ""}})
    if not result.matched_count:
        return jsonify({"error": "Only failed or superseded jobs can be retried"}), 400
    _audit("admin_job_retry", job_id)
    return jsonify({"retried": True})


# ── Requests and failures ────────────────────────────────────────────────────

@admin_bp.get("/api/admin/requests")
@_require_admin()
def admin_requests():
    from services.shared import request_metrics
    try:
        hours = max(1, min(int(request.args.get("hours", 24)), 168))
        window = max(5, min(int(request.args.get("window", 60)), 1440))
    except (TypeError, ValueError):
        hours, window = 24, 60
    return jsonify(_json({
        "summary": request_metrics.summary(window),
        "failures": request_metrics.failures(
            limit=_page_size(100, 500), user_id=str(request.args.get("userId") or ""), path=str(request.args.get("path") or ""),
            status=str(request.args.get("status") or ""), hours=hours, before=str(request.args.get("before") or "")),
        "asOf": _now(),
    }))


# ── Services: MongoDB, Redis layer, Vercel, cache, integrations ─────────────

def _mongo_report():
    import time
    from services.shared.redis_client import get_mongo_client
    client = get_mongo_client()
    if client is None:
        return {"status": "down", "detail": "MONGO_URI is not configured"}
    started = time.perf_counter()
    try:
        client.admin.command("ping")
        ping_ms = round((time.perf_counter() - started) * 1000, 1)
    except Exception as exc:
        return {"status": "down", "detail": str(exc)[:200]}
    report = {"status": "healthy", "pingMs": ping_ms, "databases": []}
    report["server"] = _safe_call(lambda: {k: v for k, v in client.server_info().items() if k in {"version", "gitVersion", "maxBsonObjectSize"}}, {})
    status = _safe_call(lambda: client.admin.command("serverStatus"), None)
    if status:
        report["serverStatus"] = {
            "connections": status.get("connections"), "opcounters": status.get("opcounters"),
            "network": {k: status.get("network", {}).get(k) for k in ("bytesIn", "bytesOut", "numRequests")},
            "uptimeSeconds": status.get("uptime"), "mem": status.get("mem"),
        }
    for db in (get_auth_db(), get_exam_db()):
        if db is None:
            continue
        entry = {"name": db.name}
        stats = _safe_call(lambda: db.command("dbStats"), {}) or {}
        entry.update({k: stats.get(k) for k in ("collections", "objects", "dataSize", "storageSize", "indexes", "indexSize", "avgObjSize")})
        collections = []
        for name in sorted(_safe_call(db.list_collection_names, []) or []):
            cstats = _safe_call(lambda: db.command("collStats", name), None)
            if cstats:
                collections.append({"name": name, "count": cstats.get("count"), "size": cstats.get("size"),
                                    "storageSize": cstats.get("storageSize"), "indexes": cstats.get("nindexes"),
                                    "indexSize": cstats.get("totalIndexSize"), "avgObjSize": cstats.get("avgObjSize")})
            else:
                collections.append({"name": name, "count": _safe_call(lambda: db[name].estimated_document_count())})
        entry["collectionStats"] = collections
        report["databases"].append(entry)
    pool = _safe_call(lambda: client.options.pool_options.max_pool_size)
    report["pool"] = {"maxPoolSize": pool}
    return report


def _redis_report():
    """CodeLeaf's Redis API is served from MongoDB; report that layer and any real Redis configured."""
    rooms = _rooms_collection()
    members = _members_collection()
    report = {
        "mode": "MongoDB-backed Redis-compatible layer (services/shared/redis_client.py)",
        "realRedisConfigured": bool(os.getenv("REDIS_URL") or os.getenv("UPSTASH_REDIS_REST_URL") or os.getenv("KV_URL")),
        "keyspaces": [],
    }
    if rooms is not None:
        report["keyspaces"].append({"name": "room:*", "collection": rooms.name, "keys": _safe_call(rooms.estimated_document_count)})
    if members is not None:
        report["keyspaces"].append({"name": "room members / leaderboards", "collection": members.name, "keys": _safe_call(members.estimated_document_count)})
    db = get_exam_db()
    if db is not None:
        for name in ("idempotency_keys", "rate_limits", "cache", "grading_locks", "kv"):
            if name in (_safe_call(db.list_collection_names, []) or []):
                report["keyspaces"].append({"name": name, "collection": name, "keys": _safe_call(db[name].estimated_document_count)})
    upstash = os.getenv("UPSTASH_REDIS_REST_URL", "").strip()
    token = os.getenv("UPSTASH_REDIS_REST_TOKEN", "").strip()
    if upstash and token:
        def _info():
            import requests as http
            r = http.get(f"{upstash.rstrip('/')}/info", headers={"Authorization": f"Bearer {token}"}, timeout=4)
            return r.json().get("result", "")[:4000]
        report["upstashInfo"] = _safe_call(_info, None)
    return report


def _cache_report():
    try:
        from services.shared.cache import get_cache_manager
        manager = get_cache_manager()
    except Exception as exc:
        return {"status": "unavailable", "detail": str(exc)[:200]}
    backend = getattr(manager, "backend", None) or getattr(manager, "_backend", None)
    store = getattr(backend, "_store", None) or getattr(backend, "_data", None)
    out = {"backend": type(backend).__name__ if backend is not None else "unknown",
           "scope": "per serverless instance (in-memory)"}
    if isinstance(store, dict):
        out["entries"] = len(store)
    for attr in ("hits", "misses", "_hits", "_misses", "stats"):
        value = getattr(manager, attr, None)
        if isinstance(value, (int, dict)):
            out[attr.strip("_")] = value
    return out


def _vercel_report():
    report = {
        "environment": os.getenv("VERCEL_ENV") or "local",
        "region": os.getenv("VERCEL_REGION") or "",
        "url": os.getenv("VERCEL_URL") or "",
        "deploymentId": os.getenv("VERCEL_DEPLOYMENT_ID") or "",
        "commit": (os.getenv("VERCEL_GIT_COMMIT_SHA") or "")[:12],
        "commitMessage": os.getenv("VERCEL_GIT_COMMIT_MESSAGE") or "",
        "branch": os.getenv("VERCEL_GIT_COMMIT_REF") or "",
        "apiConfigured": bool(os.getenv("VERCEL_API_TOKEN") and os.getenv("VERCEL_PROJECT_ID")),
    }
    token, project = os.getenv("VERCEL_API_TOKEN", "").strip(), os.getenv("VERCEL_PROJECT_ID", "").strip()
    if token and project:
        import requests as http
        team = os.getenv("VERCEL_TEAM_ID", "").strip()
        params = {"projectId": project, "limit": 15, **({"teamId": team} if team else {})}

        def _deployments():
            r = http.get("https://api.vercel.com/v6/deployments", params=params, headers={"Authorization": f"Bearer {token}"}, timeout=5)
            r.raise_for_status()
            return [{"url": d.get("url"), "state": d.get("state") or d.get("readyState"), "target": d.get("target"),
                     "createdAt": datetime.fromtimestamp((d.get("created") or 0) / 1000, tz=timezone.utc).isoformat(),
                     "commit": ((d.get("meta") or {}).get("githubCommitSha") or "")[:12],
                     "message": (d.get("meta") or {}).get("githubCommitMessage") or ""} for d in r.json().get("deployments", [])]
        report["deployments"] = _safe_call(_deployments, [])
    return report


def _integrations_report():
    flag = lambda *names: any(os.getenv(n, "").strip() for n in names)
    return [
        {"name": "MongoDB Atlas", "configured": flag("MONGO_URI"), "use": "users, exams, meetings, queue, telemetry"},
        {"name": "Execution queue (MongoDB)", "configured": _queue().enabled(), "use": "all code / query execution"},
        {"name": "CloudAMQP (legacy)", "configured": flag("CLOUDAMQP_URL"), "use": "no longer used by execution routes"},
        {"name": "Upstash QStash", "configured": flag("QSTASH_TOKEN"), "use": "exam timers"},
        {"name": "Groq AI", "configured": flag("GROQ_API_KEY"), "use": "AI assistant"},
        {"name": "Email (SMTP / provider)", "configured": flag("SMTP_HOST", "RESEND_API_KEY", "SENDGRID_API_KEY"), "use": "OTP, results"},
        {"name": "Google OAuth", "configured": flag("GOOGLE_CLIENT_ID"), "use": "sign in"},
        {"name": "GitHub OAuth", "configured": flag("GITHUB_CLIENT_ID"), "use": "sign in"},
        {"name": "Vercel API", "configured": flag("VERCEL_API_TOKEN"), "use": "deployment history in this portal"},
        {"name": "Grading drain secret", "configured": flag("EXAM_GRADING_DRAIN_SECRET"), "use": "outside cron can drain the queue"},
    ]


def _runtimes_report():
    import shutil
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    return {
        "wasmRuntimes": sorted(p.name for p in (root / "runtimes").glob("*") if p.is_dir()) if (root / "runtimes").exists() else [],
        "jdk": os.getenv("CODELEAF_JDK_HOME") or os.getenv("JAVA_HOME") or "",
        "javaOnPath": bool(shutil.which("java")),
        "quickjs": _safe_call(lambda: __import__("quickjs") and True, False),
    }


@admin_bp.get("/api/admin/services")
@_require_admin()
def admin_services():
    return jsonify(_json({
        "mongo": _safe_call(_mongo_report, {"status": "unknown"}),
        "redis": _safe_call(_redis_report, {}),
        "cache": _safe_call(_cache_report, {}),
        "vercel": _safe_call(_vercel_report, {}),
        "integrations": _safe_call(_integrations_report, []),
        "runtimes": _safe_call(_runtimes_report, {}),
        "checkedAt": _now(),
    }))


# ── Audit and settings ───────────────────────────────────────────────────────

@admin_bp.get("/api/admin/audit")
@_require_admin()
def admin_audit():
    db = get_auth_db()
    rows = list(db.admin_audit_events.find({}, {"_id": 0}).sort("createdAt", -1).limit(300)) if db is not None else []
    auth_events = list(db.auth_events.find({}, {"_id": 0, "token": 0, "password": 0}).sort("createdAt", -1).limit(300)) if db is not None else []
    return jsonify(_json({"admin": rows, "auth": auth_events}))


@admin_bp.get("/api/admin/settings")
@_require_admin()
def admin_settings():
    """Safe configuration state, never secret values."""
    q = _queue()
    return jsonify(_json({"settings": {
        "environment": os.getenv("APP_ENV", "production"),
        "authRequired": os.getenv("AUTH_REQUIRED", "0").lower() in {"1", "true", "yes"},
        "queue": q.settings(), "requestMetrics": os.getenv("REQUEST_METRICS", "1"),
        "adminRole": g.admin.get("role", "unknown"),
    }}))
