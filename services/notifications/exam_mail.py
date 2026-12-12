"""Exam details email for the mentor (HackerRank-style invitation).

Sent to the signed-in mentor in two cases:

* ``scheduled`` – right after the mentor confirms an automatic start
  ("Prepare & confirm"); re-sent when the time changes.
* ``started``   – when the mentor starts the exam manually.

The mail carries everything needed to run the exam and to forward it to
students (WhatsApp, email, LMS): the invite link and room ID, timings, rules
and proctoring guidelines, a ready-to-paste message for students, calendar
links and support links. One mail per exam event keeps volume tiny, so the
existing SMTP sender is enough.
"""

from __future__ import annotations

import html
import json
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote, urlencode

from services.shared import room_ids

ROOT = Path(__file__).resolve().parents[2]
BRAND_DIR = ROOT / "public" / "assets" / "branding"
LOGO_FILE = BRAND_DIR / "codeleaf-email-logo.png"
WORDMARK_FILE = BRAND_DIR / "codeleaf-email-wordmark.png"

GREEN = "#15803d"
GREEN_DARK = "#14532d"
INK = "#1f2937"
MUTED = "#6b7280"
LINE = "#e5e7eb"
SOFT = "#f6f8f6"

KINDS = {"scheduled", "started", "details"}


# ── Facts about the exam ────────────────────────────────────────────────────

def _flag(value) -> bool:
    return value in (True, 1, "1", "true", "True")


def _int(value, default=0) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return default


def exam_facts(room_id: str, meta: dict) -> dict:
    """Plain facts the email needs, from the stored room fields."""
    try:
        questions = json.loads(meta.get("questions") or "[]")
    except (TypeError, ValueError):
        questions = []
    types = {}
    for question in questions:
        label = {"mcq": "multiple choice", "coding": "coding", "sql": "SQL", "query": "MongoDB query"}.get(question.get("type"), "other")
        types[label] = types.get(label, 0) + 1
    languages = sorted({
        str(lang).upper() if str(lang).lower() in {"c", "sql"} else str(lang).capitalize()
        for q in questions if q.get("type") == "coding"
        for lang in (q.get("allowedLanguages") or [q.get("language") or "python"])
    })
    return {
        "roomId": room_ids.normalize(room_id),
        "displayId": room_ids.display(room_id),
        "title": (meta.get("title") or "Untitled assessment").strip(),
        "timed": _flag(meta.get("timed")),
        "duration": _int(meta.get("duration"), 60),
        "fullscreen": _flag(meta.get("fullscreenMode")),
        "maxExits": _int(meta.get("maxFullscreenExits"), 5),
        "blockCopyPaste": _flag(meta.get("blockCopyPaste")),
        "maxCopyPaste": _int(meta.get("maxCopyPasteAttempts"), 3),
        "questionCount": len(questions),
        "totalMarks": sum(_int(q.get("marks"), 0) for q in questions),
        "questionTypes": types,
        "languages": languages,
        "scheduledStartAt": _int(meta.get("scheduledStartAt"), 0) or None,
        "startedAt": _int(meta.get("startedAt"), 0) or None,
    }


# ── Time formatting in the mentor's time zone ───────────────────────────────

def _zone(offset_minutes, label):
    try:
        offset = max(-14 * 60, min(14 * 60, int(offset_minutes)))
    except (TypeError, ValueError):
        return timezone.utc, "UTC"
    sign = "+" if offset >= 0 else "-"
    hours, minutes = divmod(abs(offset), 60)
    name = f"UTC{sign}{hours:02d}:{minutes:02d}"
    label = str(label or "").strip()[:12]
    return timezone(timedelta(minutes=offset)), (f"{label} ({name})" if label and label not in name else name)


def format_when(epoch: int, offset_minutes=None, label="") -> str:
    zone, zone_name = _zone(offset_minutes, label) if offset_minutes is not None else (timezone.utc, "UTC")
    moment = datetime.fromtimestamp(int(epoch), tz=zone)
    hour = moment.strftime("%I").lstrip("0") or "12"
    return f"{moment.strftime('%a, %d %b %Y')} · {hour}:{moment.strftime('%M %p')} {zone_name}"


def _utc_stamp(epoch: int) -> str:
    return datetime.fromtimestamp(int(epoch), tz=timezone.utc).strftime("%Y%m%dT%H%M%SZ")


# ── Content ─────────────────────────────────────────────────────────────────

def _guidelines(facts: dict) -> list:
    rules = [
        "Sign in to CodeLeaf with your own account before the exam starts.",
        "Open the exam link (or enter the Room ID on the Exam portal) and fill in your name, roll number and branch exactly as registered.",
        "Use a laptop or desktop with the latest Chrome, Edge or Firefox and a stable internet connection.",
        "Your answers are saved as you work. If the page reloads, sign in again and you continue where you left off.",
    ]
    if facts["timed"]:
        rules.append(f"The exam lasts {facts['duration']} minutes from the start time. Submit your answers before the timer ends.")
    if facts["fullscreen"]:
        rules.append(f"Fullscreen is required. Leaving fullscreen is recorded; after {facts['maxExits']} exits you are removed from the exam.")
    if facts["blockCopyPaste"]:
        rules.append(f"Copy and paste are blocked. Each attempt is recorded; after {facts['maxCopyPaste']} attempts you are blocked.")
    if facts["fullscreen"] or facts["blockCopyPaste"]:
        rules.append("Proctoring events are visible to the mentor in real time.")
    rules.append("Do not share the exam link or your screen with anyone else.")
    return rules


def _proctoring_summary(facts: dict) -> str:
    parts = []
    if facts["fullscreen"]:
        parts.append(f"Fullscreen required (max {facts['maxExits']} exits)")
    if facts["blockCopyPaste"]:
        parts.append(f"Copy/paste blocked (max {facts['maxCopyPaste']} attempts)")
    return " · ".join(parts) or "Not enabled"


def _paper_summary(facts: dict) -> str:
    if not facts["questionCount"]:
        return "No questions yet"
    mix = ", ".join(f"{count} {label}" for label, count in facts["questionTypes"].items())
    marks = f" · {facts['totalMarks']} marks" if facts["totalMarks"] else ""
    return f"{facts['questionCount']} questions ({mix}){marks}"


def student_message(facts: dict, invite_url: str, when_text: str, kind: str) -> str:
    """The message the mentor forwards to students (WhatsApp, email, LMS)."""
    lines = [f"📝 {facts['title']} — CodeLeaf assessment", ""]
    if kind == "started":
        lines.append("The exam is LIVE now. Join here:")
    elif kind == "scheduled":
        lines.append(f"Starts: {when_text}")
        lines.append("Join a few minutes early using this link:")
    else:
        lines.append("Join using this link:")
    lines += [invite_url, f"Room ID: {facts['displayId']}"]
    if facts["timed"]:
        lines.append(f"Duration: {facts['duration']} minutes")
    lines += ["", "Rules:"]
    lines += [f"• {rule}" for rule in _guidelines(facts)]
    return "\n".join(lines)


def build_email(kind: str, facts: dict, *, base_url: str, mentor_name: str = "", tz_offset=None, tz_label: str = "") -> dict:
    """Subject, plain text, HTML and (for a scheduled exam) a calendar invite."""
    kind = kind if kind in KINDS else "details"
    base_url = base_url.rstrip("/")
    invite_url = f"{base_url}/j/{facts['roomId']}"
    dashboard_url = f"{base_url}/createExam"
    start_epoch = facts["scheduledStartAt"] if kind == "scheduled" else (facts["startedAt"] or int(time.time()))
    when_text = format_when(start_epoch, tz_offset, tz_label) if start_epoch else ""
    end_epoch = start_epoch + facts["duration"] * 60 if (start_epoch and facts["timed"]) else None
    title = facts["title"]
    name = (mentor_name or "there").split(" ")[0]

    if kind == "scheduled":
        subject = f"Scheduled: “{title}” starts {when_text}"
        pill, pill_color = "SCHEDULED", "#fde68a"
        headline = "Your exam is scheduled"
        intro = (f"Hi {name}, “{title}” will start automatically at <b>{html.escape(when_text)}</b>. "
                 "Share the link below with your students so they can join the waiting room before it begins.")
        intro_text = f"Hi {name}, “{title}” will start automatically at {when_text}. Share the link below with your students."
        mentor_note = ("The exam opens for everyone at the scheduled time; you do not need to be online. "
                       "If you edit the questions, click “Prepare & confirm” on the dashboard again, otherwise the exam will not start on its own.")
    elif kind == "started":
        subject = f"Live now: “{title}” — share the link with your students"
        pill, pill_color = "LIVE NOW", "#bbf7d0"
        headline = "Your exam is live"
        intro = (f"Hi {name}, you started “{title}” at <b>{html.escape(when_text)}</b>. "
                 "Students can join right away with the link below.")
        intro_text = f"Hi {name}, you started “{title}” at {when_text}. Students can join right away with the link below."
        mentor_note = "Follow progress on the live leaderboard. End the exam from the dashboard when you are done; results stay available for export."
    else:
        subject = f"Exam details: “{title}”"
        pill, pill_color = "DETAILS", "#e5e7eb"
        headline = "Your exam details"
        intro = f"Hi {name}, here are the details for “{title}”. Share the link below with your students."
        intro_text = intro
        mentor_note = "Start the exam from the dashboard when you are ready, or schedule an automatic start."

    mentor_note += (" To manage the exam later (edit, monitor, end), open the same exam link while signed in with "
                    "this account: you land in the mentor console, never in the student view. "
                    "When the exam ends you receive the results sheets by email.")
    share_text = student_message(facts, invite_url, when_text, kind)
    whatsapp_url = "https://wa.me/?" + urlencode({"text": share_text})
    calendar_url = ""
    ics = ""
    if kind == "scheduled" and start_epoch:
        finish = end_epoch or start_epoch + 60 * 60
        calendar_url = "https://calendar.google.com/calendar/render?" + urlencode({
            "action": "TEMPLATE",
            "text": f"{title} (CodeLeaf exam)",
            "dates": f"{_utc_stamp(start_epoch)}/{_utc_stamp(finish)}",
            "details": f"Join: {invite_url}\nRoom ID: {facts['displayId']}",
            "location": invite_url,
        })
        ics = "\r\n".join([
            "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CodeLeaf//Exams//EN", "METHOD:PUBLISH",
            "BEGIN:VEVENT",
            f"UID:exam-{facts['roomId']}-{start_epoch}@codeleaf",
            f"DTSTAMP:{_utc_stamp(int(time.time()))}",
            f"DTSTART:{_utc_stamp(start_epoch)}",
            f"DTEND:{_utc_stamp(finish)}",
            "SUMMARY:" + _ics_escape(f"{title} (CodeLeaf exam)"),
            "DESCRIPTION:" + _ics_escape(f"Join: {invite_url}\nRoom ID: {facts['displayId']}"),
            f"URL:{invite_url}",
            "BEGIN:VALARM", "TRIGGER:-PT15M", "ACTION:DISPLAY", "DESCRIPTION:Exam starts in 15 minutes", "END:VALARM",
            "END:VEVENT", "END:VCALENDAR", "",
        ])

    rows = [
        ("Room ID", f'<span style="font:700 18px/1.2 Consolas,Menlo,monospace;letter-spacing:1px;color:{INK}">{html.escape(facts["displayId"])}</span>'),
        ("Exam link", f'<a href="{html.escape(invite_url)}" style="color:{GREEN};word-break:break-all">{html.escape(invite_url)}</a>'),
        ("Starts" if kind == "scheduled" else "Started" if kind == "started" else "Start", html.escape(when_text or "When you start it from the dashboard")),
        ("Ends", html.escape(format_when(end_epoch, tz_offset, tz_label)) if end_epoch else ("When you end it from the dashboard" if not facts["timed"] else "Duration after the start")),
        ("Duration", f"{facts['duration']} minutes" if facts["timed"] else "Untimed"),
        ("Question paper", html.escape(_paper_summary(facts))),
    ]
    if facts["languages"]:
        rows.append(("Languages", html.escape(", ".join(facts["languages"]))))
    if facts["fullscreen"] or facts["blockCopyPaste"]:   # only rules that are actually on
        rows.append(("Proctoring", html.escape(_proctoring_summary(facts))))
    detail_rows = "".join(
        f'<tr><td style="padding:9px 0;border-bottom:1px solid {LINE};color:{MUTED};font-size:13px;width:140px;vertical-align:top">{label}</td>'
        f'<td style="padding:9px 0;border-bottom:1px solid {LINE};color:{INK};font-size:14px">{value}</td></tr>'
        for label, value in rows
    )
    calendar_button = (
        f'<a href="{html.escape(calendar_url)}" style="display:inline-block;margin:6px 8px 0 0;padding:9px 14px;border:1px solid {LINE};border-radius:6px;color:{INK};text-decoration:none;font-size:13px">📅 Add to Google Calendar</a>'
        if calendar_url else ""
    )
    support = [
        ("Help & FAQ", f"{base_url}/faq"),
        ("Contact support", f"{base_url}/contact"),
        ("Privacy", f"{base_url}/privacy"),
        ("Terms", f"{base_url}/terms"),
    ]
    support_links = " &nbsp;·&nbsp; ".join(
        f'<a href="{html.escape(url)}" style="color:{MUTED}">{label}</a>' for label, url in support
    )

    html_body = f"""<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{html.escape(subject)}</title></head>
<body style="margin:0;padding:0;background:#eef2ee;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:{INK}">
<div style="display:none;max-height:0;overflow:hidden">{html.escape(intro_text)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2ee;padding:24px 12px">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid {LINE}">
  <tr><td style="padding:18px 28px;background:#ffffff;border-bottom:1px solid {LINE}">
    <img src="cid:codeleaf-wordmark" width="128" alt="CodeLeaf" style="display:block;border:0;height:auto">
  </td></tr>
  <tr><td style="padding:30px 28px;background:{GREEN_DARK};background-image:linear-gradient(135deg,{GREEN_DARK},{GREEN});color:#ffffff">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:middle">
        <span style="display:inline-block;padding:3px 9px;border-radius:999px;background:{pill_color};color:{GREEN_DARK};font:700 11px/1.4 Segoe UI,Arial,sans-serif;letter-spacing:.08em">{pill}</span>
        <div style="margin-top:12px;font-size:13px;opacity:.85">{headline}</div>
        <div style="margin-top:4px;font-size:24px;font-weight:700;line-height:1.25">{html.escape(title)}</div>
        <div style="margin-top:6px;font-size:13px;opacity:.85">Hosted by {html.escape(mentor_name or 'you')} on CodeLeaf</div>
      </td>
      <td width="64" style="vertical-align:middle;text-align:right"><img src="cid:codeleaf-logo" width="56" height="56" alt="" style="display:inline-block;border:0;border-radius:50%;background:#ffffff"></td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:26px 28px 8px;font-size:15px;line-height:1.6">
    <p style="margin:0 0 18px">{intro}</p>
    <a href="{html.escape(invite_url)}" style="display:inline-block;padding:12px 22px;background:{GREEN};color:#ffffff;border-radius:6px;font-weight:700;text-decoration:none;font-size:15px">Open exam link</a>
    <a href="{html.escape(dashboard_url)}" style="display:inline-block;margin-left:8px;padding:11px 18px;border:1px solid {LINE};border-radius:6px;color:{INK};text-decoration:none;font-size:14px">Mentor dashboard</a>
  </td></tr>
  <tr><td style="padding:18px 28px 6px">
    <div style="font:700 12px/1 Segoe UI,Arial,sans-serif;letter-spacing:.08em;color:{MUTED};text-transform:uppercase;margin-bottom:6px">Exam details</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">{detail_rows}</table>
  </td></tr>
  <tr><td style="padding:22px 28px 4px">
    <div style="background:{SOFT};border:1px solid {LINE};border-left:4px solid {GREEN};border-radius:8px;padding:16px 18px">
      <div style="font-weight:700;font-size:15px;margin-bottom:6px">Forward to your students</div>
      <div style="font-size:13px;color:{MUTED};margin-bottom:10px">Copy this message into WhatsApp, email or your class group, or use the button below.</div>
      <pre style="margin:0;white-space:pre-wrap;word-break:break-word;font:13px/1.55 Consolas,Menlo,monospace;color:{INK};background:#ffffff;border:1px solid {LINE};border-radius:6px;padding:12px">{html.escape(share_text)}</pre>
      <a href="{html.escape(whatsapp_url)}" style="display:inline-block;margin:12px 8px 0 0;padding:9px 14px;background:#25d366;color:#ffffff;border-radius:6px;text-decoration:none;font-weight:700;font-size:13px">Share on WhatsApp</a>{calendar_button}
    </div>
  </td></tr>
  <tr><td style="padding:20px 28px 26px">
    <div style="border:1px solid {LINE};border-radius:8px;padding:14px 16px;font-size:13px;line-height:1.55;color:{INK}">
      <b>For you as the mentor:</b> {html.escape(mentor_note)}
    </div>
  </td></tr>
  <tr><td style="padding:18px 28px;background:{SOFT};border-top:1px solid {LINE};font-size:12px;line-height:1.6;color:{MUTED}">
    <div>{support_links}</div>
    <div style="margin-top:6px">You are receiving this because you created this exam on CodeLeaf. Exam rooms and their data are deleted automatically a day after the exam was last used.</div>
  </td></tr>
</table>
</td></tr></table>
</body></html>"""

    text_lines = [
        headline.upper(), "", intro_text, "",
        f"Exam link: {invite_url}",
        f"Room ID:   {facts['displayId']}",
        f"{'Starts' if kind == 'scheduled' else 'Started' if kind == 'started' else 'Start'}:    {when_text or 'When you start it from the dashboard'}",
        f"Ends:      {format_when(end_epoch, tz_offset, tz_label) if end_epoch else ('When you end it' if not facts['timed'] else 'Duration after the start')}",
        f"Duration:  {str(facts['duration']) + ' minutes' if facts['timed'] else 'Untimed'}",
        f"Paper:     {_paper_summary(facts)}",
    ] + ([f"Proctoring: {_proctoring_summary(facts)}"] if facts["fullscreen"] or facts["blockCopyPaste"] else []) + [
        "", "— Forward to your students —", share_text, "",
        f"Share on WhatsApp: {whatsapp_url}",
    ]
    if calendar_url:
        text_lines.append(f"Add to Google Calendar: {calendar_url}")
    text_lines += ["", f"For you as the mentor: {mentor_note}", f"Dashboard: {dashboard_url}", "",
                   "Help: " + "  |  ".join(f"{label}: {url}" for label, url in support)]
    return {
        "subject": subject,
        "text": "\n".join(text_lines),
        "html": html_body,
        "ics": ics,
        "shareText": share_text,
        "inviteUrl": invite_url,
    }


def _ics_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def inline_images() -> list:
    """(cid, bytes) for the logo and wordmark referenced by the HTML."""
    images = []
    for cid, path in (("codeleaf-logo", LOGO_FILE), ("codeleaf-wordmark", WORDMARK_FILE)):
        try:
            images.append((cid, path.read_bytes()))
        except OSError:
            continue
    return images


def mask_email(address: str) -> str:
    local, _, domain = str(address or "").partition("@")
    if not domain:
        return ""
    return (local[:2] + "•••" if len(local) > 2 else local[:1] + "•••") + "@" + domain


def send_exam_email(room_id: str, kind: str, *, user: dict, base_url: str, tz_offset=None, tz_label: str = "", force: bool = False) -> dict:
    """Email the exam details to the signed-in mentor; never raises.

    Each event is mailed once (a retry or a double click does not send a
    second copy); a changed schedule is a new event. ``force`` re-sends.
    """
    from services.auth.auth_service import _send_email_message
    from services.shared.redis_client import hgetall, redis_cmd, room_key

    recipient = str((user or {}).get("email") or "").strip()
    if not recipient:
        return {"sent": False, "reason": "no_email"}
    try:
        meta = hgetall(room_key(room_id))
        if not meta:
            return {"sent": False, "reason": "room_not_found"}
        facts = exam_facts(room_id, meta)
        event_key = f"{kind}:{facts['scheduledStartAt'] if kind == 'scheduled' else facts['startedAt'] or ''}"
        if not force and meta.get("mentorMailSent") == event_key:
            return {"sent": False, "reason": "already_sent", "to": mask_email(recipient)}
        mail = build_email(kind, facts, base_url=base_url, mentor_name=(user or {}).get("name", ""), tz_offset=tz_offset, tz_label=tz_label)
        attachments = [("exam.ics", "text", "calendar", mail["ics"].encode("utf-8"))] if mail["ics"] else []
        _send_email_message(mail["subject"], recipient, mail["text"], html_body=mail["html"],
                            inline_images=inline_images(), attachments=attachments)
        redis_cmd([["HSET", room_key(room_id), "mentorMailSent", event_key]])
        return {"sent": True, "to": mask_email(recipient)}
    except Exception as exc:  # the exam action itself must never fail because of mail
        return {"sent": False, "reason": "error", "error": str(exc)[:200], "to": mask_email(recipient)}
