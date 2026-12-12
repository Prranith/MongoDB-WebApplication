"""Results email for the mentor, sent once when an exam ends.

It carries two CSV sheets and a link to the full exam archive:

* ``results_all.csv``   – every student, with score, flag counts and blocked state.
* ``results_clean.csv`` – only students with zero suspicious activity
  (no fullscreen exits, no copy/paste attempts, never blocked).
* A signed link to download the exam archive (questions, submissions,
  proctoring and leaderboard: the data the playback view uses). The archive
  is too large to attach, and the link expires after 24 hours because the
  room data itself is only kept for a day.

The mail is sent at most once per exam (guarded in the room hash) and never
raises: ending an exam must not fail because of email.
"""

from __future__ import annotations

import csv
import hashlib
import hmac
import html
import io
import os
import time
from datetime import datetime, timezone

from services.notifications.exam_mail import (
    GREEN, GREEN_DARK, INK, LINE, MUTED, SOFT, exam_facts, format_when, inline_images, mask_email,
)
from services.shared import room_ids

ARCHIVE_LINK_SECONDS = 24 * 60 * 60

COLUMNS = [
    "Rank", "Name", "Roll No", "Branch", "Score", "Max Score", "Answered", "Correct",
    "Fullscreen Exits", "Copy/Paste Attempts", "Total Flags", "Blocked", "Block Reason",
    "Joined At (UTC)", "Last Submission (UTC)",
]


def _secret() -> bytes:
    return (os.getenv("AUTH_SECRET_KEY", "").strip() or "development-only-secret").encode()


def sign_archive(room_id: str, expires: int) -> str:
    message = f"exam-archive:{room_ids.normalize(room_id)}:{int(expires)}".encode()
    return hmac.new(_secret(), message, hashlib.sha256).hexdigest()


def verify_archive(room_id: str, expires, signature: str) -> bool:
    try:
        expires = int(expires)
    except (TypeError, ValueError):
        return False
    if expires < int(time.time()):
        return False
    return hmac.compare_digest(sign_archive(room_id, expires), str(signature or ""))


def archive_url(base_url: str, room_id: str, now: int | None = None) -> tuple[str, int]:
    expires = int(now or time.time()) + ARCHIVE_LINK_SECONDS
    clean = room_ids.normalize(room_id)
    url = f"{base_url.rstrip('/')}/api/exam/room/{clean}/archive/download?exp={expires}&sig={sign_archive(clean, expires)}"
    return url, expires


def _stamp(epoch) -> str:
    try:
        epoch = int(epoch or 0)
    except (TypeError, ValueError):
        epoch = 0
    return datetime.fromtimestamp(epoch, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S") if epoch > 0 else ""


def flags(row: dict) -> int:
    return int(row.get("fullscreenExits") or 0) + int(row.get("copyPasteAttempts") or 0)


def is_clean(row: dict) -> bool:
    return flags(row) == 0 and not row.get("isBlocked")


def _csv_safe(value):
    # Spreadsheet formula injection: a student name like "=HYPERLINK(...)".
    text = str(value if value is not None else "")
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def results_csv(rows: list, max_score) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(COLUMNS)
    for row in rows:
        writer.writerow([_csv_safe(v) for v in (
            row.get("rank", ""), row.get("name", ""), row.get("rollNo", ""), row.get("branch", ""),
            row.get("totalScore", 0), max_score, row.get("answered", 0), row.get("correct", 0),
            row.get("fullscreenExits", 0), row.get("copyPasteAttempts", 0), flags(row),
            "Yes" if row.get("isBlocked") else "No", row.get("blockReason", ""),
            _stamp(row.get("joinedAt")), _stamp(row.get("lastSubmission")),
        )])
    # UTF-8 with BOM so Excel shows names in any script correctly.
    return ("﻿" + buffer.getvalue()).encode("utf-8")


def build_results_email(facts: dict, rows: list, max_score, *, base_url: str, archive_link: str,
                        archive_expires: int, ended_at: int, mentor_name: str = "") -> dict:
    title = facts["title"]
    name = (mentor_name or "there").split(" ")[0]
    clean_rows = [row for row in rows if is_clean(row)]
    flagged = len(rows) - len(clean_rows)
    blocked = sum(1 for row in rows if row.get("isBlocked"))
    scores = [float(row.get("totalScore") or 0) for row in rows]
    average = round(sum(scores) / len(scores), 1) if scores else 0
    top = max(scores) if scores else 0
    started = facts.get("startedAt")
    window = (f"{format_when(started)} → {format_when(ended_at)}" if started else format_when(ended_at))
    expires_text = format_when(archive_expires)
    subject = f"Results: “{title}” — {len(rows)} student{'s' if len(rows) != 1 else ''}"

    def stat(label, value, color=INK):
        return (f'<td style="padding:12px 8px;text-align:center;border:1px solid {LINE};border-radius:8px">'
                f'<div style="font-size:22px;font-weight:700;color:{color}">{html.escape(str(value))}</div>'
                f'<div style="font-size:11px;color:{MUTED};letter-spacing:.06em;text-transform:uppercase">{label}</div></td>')

    top_rows = "".join(
        f'<tr><td style="padding:7px 6px;border-bottom:1px solid {LINE};color:{MUTED}">{row.get("rank", "")}</td>'
        f'<td style="padding:7px 6px;border-bottom:1px solid {LINE}">{html.escape(str(row.get("name", "")))}'
        f'<div style="font-size:11px;color:{MUTED}">{html.escape(str(row.get("rollNo", "")))}</div></td>'
        f'<td style="padding:7px 6px;border-bottom:1px solid {LINE};text-align:right;font-weight:700">{row.get("totalScore", 0)}</td>'
        f'<td style="padding:7px 6px;border-bottom:1px solid {LINE};text-align:right;color:{"#b91c1c" if not is_clean(row) else GREEN}">'
        f'{"Blocked" if row.get("isBlocked") else (str(flags(row)) + " flags") if flags(row) else "Clean"}</td></tr>'
        for row in rows[:10]
    )
    table = (
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;color:{INK}">'
        f'<tr><th align="left" style="padding:6px;color:{MUTED};font-size:11px">#</th><th align="left" style="padding:6px;color:{MUTED};font-size:11px">STUDENT</th>'
        f'<th align="right" style="padding:6px;color:{MUTED};font-size:11px">SCORE</th><th align="right" style="padding:6px;color:{MUTED};font-size:11px">PROCTORING</th></tr>'
        f"{top_rows}</table>"
    ) if rows else f'<div style="color:{MUTED};font-size:13px">No students joined this exam.</div>'

    html_body = f"""<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{html.escape(subject)}</title></head>
<body style="margin:0;padding:0;background:#eef2ee;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:{INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2ee;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid {LINE}">
  <tr><td style="padding:18px 28px;border-bottom:1px solid {LINE}"><img src="cid:codeleaf-wordmark" width="128" alt="CodeLeaf" style="display:block;border:0;height:auto"></td></tr>
  <tr><td style="padding:28px;background:{GREEN_DARK};background-image:linear-gradient(135deg,{GREEN_DARK},{GREEN});color:#ffffff">
    <span style="display:inline-block;padding:3px 9px;border-radius:999px;background:#e5e7eb;color:{GREEN_DARK};font:700 11px/1.4 Segoe UI,Arial,sans-serif;letter-spacing:.08em">COMPLETED</span>
    <div style="margin-top:12px;font-size:13px;opacity:.85">Exam results</div>
    <div style="margin-top:4px;font-size:24px;font-weight:700;line-height:1.25">{html.escape(title)}</div>
    <div style="margin-top:6px;font-size:13px;opacity:.85">Room {html.escape(facts['displayId'])} · {html.escape(window)}</div>
  </td></tr>
  <tr><td style="padding:24px 28px 6px;font-size:15px;line-height:1.6">
    <p style="margin:0">Hi {html.escape(name)}, your exam has ended. Two results sheets are attached:
    <b>results_all.csv</b> (every student, with proctoring flags) and <b>results_clean.csv</b> (only students with no suspicious activity).</p>
  </td></tr>
  <tr><td style="padding:14px 28px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="6"><tr>
      {stat("Students", len(rows))}{stat("Clean", len(clean_rows), GREEN)}{stat("Flagged", flagged, "#b45309")}{stat("Blocked", blocked, "#b91c1c")}
    </tr><tr>{stat("Average", average)}{stat("Top score", int(top) if float(top).is_integer() else top)}{stat("Max marks", max_score)}{stat("Questions", facts['questionCount'])}</tr></table>
  </td></tr>
  <tr><td style="padding:10px 28px">
    <div style="font:700 12px/1 Segoe UI,Arial,sans-serif;letter-spacing:.08em;color:{MUTED};text-transform:uppercase;margin-bottom:8px">Top {min(10, len(rows)) or ''} students</div>
    {table}
  </td></tr>
  <tr><td style="padding:18px 28px 8px">
    <div style="background:{SOFT};border:1px solid {LINE};border-left:4px solid {GREEN};border-radius:8px;padding:16px 18px;font-size:13px;line-height:1.6">
      <div style="font-weight:700;font-size:15px;margin-bottom:4px">Full exam archive</div>
      Questions, every submission, proctoring events and the leaderboard, for playback or your records.
      <div style="margin-top:10px"><a href="{html.escape(archive_link)}" style="display:inline-block;padding:10px 18px;background:{GREEN};color:#ffffff;border-radius:6px;font-weight:700;text-decoration:none">Download archive (.json)</a></div>
      <div style="margin-top:8px;color:#b45309"><b>This link expires {html.escape(expires_text)}</b> (24 hours), when the room data is deleted.</div>
    </div>
  </td></tr>
  <tr><td style="padding:18px 28px;background:{SOFT};border-top:1px solid {LINE};font-size:12px;line-height:1.6;color:{MUTED}">
    “Flags” count fullscreen exits and copy/paste attempts. A clean student has no flags and was never blocked.<br>
    You are receiving this because you hosted this exam on CodeLeaf.
  </td></tr>
</table></td></tr></table></body></html>"""

    text = "\n".join([
        f"EXAM RESULTS — {title}", f"Room {facts['displayId']} · {window}", "",
        f"Hi {name}, your exam has ended. Two sheets are attached: results_all.csv and results_clean.csv.",
        "", f"Students: {len(rows)}   Clean: {len(clean_rows)}   Flagged: {flagged}   Blocked: {blocked}",
        f"Average: {average}   Top score: {top}   Max marks: {max_score}", "",
        f"Download the full exam archive (expires {expires_text}):", archive_link,
    ])
    return {"subject": subject, "html": html_body, "text": text,
            "allCsv": results_csv(rows, max_score), "cleanCsv": results_csv(clean_rows, max_score),
            "cleanCount": len(clean_rows)}


def send_results_email(room_id: str, *, base_url: str = "", force: bool = False) -> dict:
    """Mail the results to the room's mentor once; never raises."""
    from services.auth.auth_service import _send_email_message
    from services.leaderboard.leaderboard_service import LeaderboardService
    from services.shared.redis_client import hgetall, redis_cmd, room_key

    try:
        meta = hgetall(room_key(room_id))
        if not meta:
            return {"sent": False, "reason": "room_not_found"}
        recipient = str(meta.get("mentorEmail") or "").strip()
        if not recipient:
            return {"sent": False, "reason": "no_email"}
        if not force:
            claimed = (redis_cmd([["HSETNX", room_key(room_id), "resultsMailSent", str(int(time.time()))]]) or [0])[0]
            if not claimed:
                return {"sent": False, "reason": "already_sent", "to": mask_email(recipient)}
        base = (base_url or meta.get("mailBaseUrl") or os.getenv("PUBLIC_APP_URL") or "https://codeleaf-org.vercel.app").rstrip("/")
        board = LeaderboardService.get_room_leaderboard(room_id)
        rows = board.get("leaderboard") or []
        max_score = board.get("maxScore", 0)
        link, expires = archive_url(base, room_id)
        ended_at = int(float(meta.get("endedAt") or time.time()))
        mail = build_results_email(exam_facts(room_id, meta), rows, max_score, base_url=base, archive_link=link,
                                   archive_expires=expires, ended_at=ended_at, mentor_name=meta.get("mentorName", ""))
        attachments = [
            ("results_all.csv", "text", "csv", mail["allCsv"]),
            ("results_clean.csv", "text", "csv", mail["cleanCsv"]),
        ]
        try:
            _send_email_message(mail["subject"], recipient, mail["text"], html_body=mail["html"],
                                inline_images=inline_images(), attachments=attachments)
        except Exception:
            if not force:   # let a later trigger try again
                redis_cmd([["HDEL", room_key(room_id), "resultsMailSent"]])
            raise
        return {"sent": True, "to": mask_email(recipient)}
    except Exception as exc:
        return {"sent": False, "reason": "error", "error": str(exc)[:200]}
