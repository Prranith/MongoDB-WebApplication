"""The exam details email for the mentor (scheduled / live / details).

Carries what the mentor needs to run the exam and forward it to students:
invite link and room id, timings, rules and proctoring guidelines, a
ready-to-paste student message, calendar links (.ics for scheduled exams).
Kind-specific wording and behaviour (start time, calendar invite) is a
Registry/Strategy of :class:`KindCopy`, not a branch chain: a new kind is a new
``COPY`` entry. Calendar rendering lives in ``domain.calendar``.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from urllib.parse import urlencode

from codeleaf.contracts.notification import Attachment
from codeleaf.services.notification.application.composed import ComposedEmail
from codeleaf.services.notification.application.layout import (
    INK,
    LINE,
    MUTED,
    Hero,
    button,
    callout,
    esc,
    heading,
    page,
    section,
)
from codeleaf.services.notification.application.links import AppLinks
from codeleaf.services.notification.domain.calendar import CalendarInvite
from codeleaf.services.notification.domain.model import ExamFacts, NotificationKind
from codeleaf.services.notification.domain.results_sheet import display_number
from codeleaf.services.notification.domain.time_format import Zone, format_when

_FOOTER_NOTE = ("You are receiving this because you created this exam on CodeLeaf. Exam rooms and their data are "
                "deleted automatically a day after the exam was last used.")
_MANAGE_NOTE = (" To manage the exam later (edit, monitor, end), open the same exam link while signed in with this "
                "account: you land in the mentor console, never in the student view. When the exam ends you "
                "receive the results sheets by email.")


@dataclass(frozen=True)
class KindCopy:
    pill: str
    pill_color: str
    headline: str
    start_label: str
    subject: Callable[[str, str], str]           # (title, when) -> subject
    intro: Callable[[str, str, str], str]        # (first name, title, when) -> plain sentence
    mentor_note: str
    student_lines: Callable[[str], list[str]]    # (when) -> lines before the link
    start_of: Callable[[ExamFacts, datetime], datetime | None]  # (facts, now) -> start shown, if any
    offers_calendar: bool = False                # attach an .ics and a Google Calendar link


COPY: dict[NotificationKind, KindCopy] = {
    NotificationKind.SCHEDULED: KindCopy(
        pill="SCHEDULED", pill_color="#fde68a", headline="Your exam is scheduled", start_label="Starts",
        subject=lambda title, when: f"Scheduled: “{title}” starts {when}",
        intro=lambda name, title, when: (f"Hi {name}, “{title}” will start automatically at {when}. Share the link "
                                         "below with your students so they can join the waiting room before it "
                                         "begins."),
        mentor_note=("The exam opens for everyone at the scheduled time; you do not need to be online. If you edit "
                     "the questions, confirm the schedule on the dashboard again, otherwise the exam will not start "
                     "on its own."),
        student_lines=lambda when: [f"Starts: {when}", "Join a few minutes early using this link:"],
        start_of=lambda facts, now: facts.scheduled_start_at, offers_calendar=True),
    NotificationKind.STARTED: KindCopy(
        pill="LIVE NOW", pill_color="#bbf7d0", headline="Your exam is live", start_label="Started",
        subject=lambda title, when: f"Live now: “{title}” — share the link with your students",
        intro=lambda name, title, when: (f"Hi {name}, you started “{title}” at {when}. Students can join right away "
                                         "with the link below."),
        mentor_note=("Follow progress on the live leaderboard. End the exam from the dashboard when you are done; "
                     "results stay available for export."),
        student_lines=lambda when: ["The exam is LIVE now. Join here:"],
        start_of=lambda facts, now: facts.started_at or now),
    NotificationKind.DETAILS: KindCopy(
        pill="DETAILS", pill_color="#e5e7eb", headline="Your exam details", start_label="Start",
        subject=lambda title, when: f"Exam details: “{title}”",
        intro=lambda name, title, when: (f"Hi {name}, here are the details for “{title}”. Share the link below "
                                         "with your students."),
        mentor_note="Start the exam from the dashboard when you are ready, or schedule an automatic start.",
        student_lines=lambda when: ["Join using this link:"],
        start_of=lambda facts, now: None),
}


def guidelines(facts: ExamFacts) -> list[str]:
    rules = [
        "Sign in to CodeLeaf with your own account before the exam starts.",
        "Open the exam link (or enter the Room ID on the Exam portal) and fill in your name, roll number and branch "
        "exactly as registered.",
        "Use a laptop or desktop with the latest Chrome, Edge or Firefox and a stable internet connection.",
        "Your answers are saved as you work. If the page reloads, sign in again and you continue where you left off.",
    ]
    if facts.timed:
        rules.append(f"The exam lasts {facts.duration_minutes} minutes from the start time. "
                     "Submit your answers before the timer ends.")
    if facts.fullscreen:
        rules.append(f"Fullscreen is required. Leaving fullscreen is recorded; after {facts.max_fullscreen_exits} "
                     "exits you are removed from the exam.")
    if facts.block_copy_paste:
        rules.append(f"Copy and paste are blocked. Each attempt is recorded; after {facts.max_copy_paste} attempts "
                     "you are blocked.")
    if facts.strict:
        rules.append("Strict proctoring is on. You need a computer with Chrome or Edge and one display, and you share "
                     "your entire screen during the exam. Close every other program first, and turn notifications off.")
        rules.append("Switching tabs or windows, taking a screenshot, opening anything over the exam or stopping the "
                     "screen share ends your exam at once, and a picture of your screen is sent to the mentor.")
    if facts.proctored:
        rules.append("Proctoring events are visible to the mentor in real time.")
    rules.append("Do not share the exam link or your screen with anyone else.")
    return rules


QUESTION_TYPE_LABELS = {"mcq": "multiple choice", "coding": "coding", "sql": "SQL", "query": "MongoDB query",
                        "mongo": "MongoDB query"}
_UPPERCASE_LANGUAGES = {"c", "sql"}


def paper_summary(facts: ExamFacts) -> str:
    """``12 questions (8 multiple choice, 4 coding) · 40 marks``."""
    if not facts.question_count:
        return "No questions yet"
    labels = [QUESTION_TYPE_LABELS.get(t.lower(), "other") for t in facts.question_types]
    if len(labels) == facts.question_count:  # one entry per question: show counts
        counts: dict[str, int] = {}
        for label in labels:
            counts[label] = counts.get(label, 0) + 1
        mix = ", ".join(f"{count} {label}" for label, count in counts.items())
    else:
        mix = ", ".join(dict.fromkeys(labels))
    marks = f" · {display_number(facts.total_marks)} marks" if facts.total_marks else ""
    return f"{facts.question_count} questions" + (f" ({mix})" if mix else "") + marks


def language_list(facts: ExamFacts) -> str:
    names = {lang.upper() if lang.lower() in _UPPERCASE_LANGUAGES else lang.capitalize()
             for lang in facts.languages if lang}
    return ", ".join(sorted(names))


def proctoring_summary(facts: ExamFacts) -> str:
    parts = []
    if facts.fullscreen:
        parts.append(f"Fullscreen required (max {facts.max_fullscreen_exits} exits)")
    if facts.block_copy_paste:
        parts.append(f"Copy/paste blocked (max {facts.max_copy_paste} attempts)")
    if facts.strict:
        parts.append("Strict proctoring (screen shared; one tab switch, screenshot or overlay ends the exam)")
    return " · ".join(parts) or "Not enabled"


@dataclass(frozen=True)
class _Draft:
    """Everything one details email shows, computed once and rendered as HTML and as text."""

    facts: ExamFacts
    copy: KindCopy
    mentor_name: str
    subject: str
    intro: str
    invite: str
    rows: list[tuple[str, str, str]]
    share_text: str
    calendar_url: str


class ExamDetailsEmail:
    def __init__(self, links: AppLinks) -> None:
        self._links = links

    def compose(self, kind: NotificationKind, facts: ExamFacts, *, mentor_name: str, zone: Zone,
                now: datetime) -> ComposedEmail:
        copy = COPY.get(kind, COPY[NotificationKind.DETAILS])
        start = copy.start_of(facts, now)
        when = format_when(start, zone) if start else ""
        end = start + timedelta(minutes=facts.duration_minutes) if (start and facts.timed) else None
        first_name = (mentor_name or "there").split(" ")[0]
        invite = self._links.invite(facts.room_id)
        calendar_url, ics = self._calendar(facts, invite, start, end, now) if copy.offers_calendar and start \
            else ("", "")
        draft = _Draft(facts=facts, copy=copy, mentor_name=mentor_name, subject=copy.subject(facts.title, when),
                       intro=copy.intro(first_name, facts.title, when), invite=invite,
                       rows=self._rows(facts, copy, invite, when, end, zone),
                       share_text=self._student_message(facts, copy, invite, when), calendar_url=calendar_url)
        attachments = (Attachment("exam.ics", ics.encode("utf-8"), "text/calendar"),) if ics else ()
        return ComposedEmail(subject=draft.subject, html=self._html(draft), text=self._text(draft),
                             attachments=attachments)

    def _html(self, d: _Draft) -> str:
        copy, share_text = d.copy, d.share_text
        return page(
            subject=d.subject, preheader=d.intro,
            hero=Hero(pill=copy.pill, pill_color=copy.pill_color, eyebrow=copy.headline, title=d.facts.title,
                      subtitle=f"Hosted by {d.mentor_name or 'you'} on CodeLeaf"),
            sections=[
                section(f'<p style="margin:0 0 12px;font-size:15px;line-height:1.6">{esc(d.intro)}</p>'
                        + button("Open exam link", d.invite) + button("Mentor dashboard", self._links.dashboard(),
                                                                      primary=False), padding="26px 28px 8px"),
                section(heading("Exam details") + '<table role="presentation" width="100%" cellpadding="0" '
                        'cellspacing="0">' + "".join(_row_html(label, value) for label, value, _ in d.rows)
                        + "</table>"),
                section(callout(
                    '<div style="font-weight:700;font-size:15px;margin-bottom:6px">Forward to your students</div>'
                    f'<div style="color:{MUTED};margin-bottom:10px">Copy this message into WhatsApp, email or your '
                    'class group.</div>'
                    f'<pre style="margin:0;white-space:pre-wrap;word-break:break-word;font:13px/1.55 Consolas,Menlo,'
                    f'monospace;color:{INK};background:#ffffff;border:1px solid {LINE};border-radius:6px;'
                    f'padding:12px">{esc(share_text)}</pre>'
                    + button("Share on WhatsApp", "https://wa.me/?" + urlencode({"text": share_text}))
                    + button("Add to Google Calendar", d.calendar_url, primary=False)), padding="22px 28px 4px"),
                section(f'<div style="border:1px solid {LINE};border-radius:8px;padding:14px 16px;font-size:13px;'
                        f'line-height:1.55"><b>For you as the mentor:</b> {esc(copy.mentor_note + _MANAGE_NOTE)}'
                        '</div>', padding="20px 28px 26px"),
            ],
            footer_html=self._footer())

    @staticmethod
    def _text(d: _Draft) -> str:
        text_lines = [d.copy.headline.upper(), "", d.intro, ""]
        text_lines += [f"{label}: {plain}" for label, plain in ((r[0], r[2]) for r in d.rows)]
        text_lines += ["", "— Forward to your students —", d.share_text, "",
                       f"For you as the mentor: {d.copy.mentor_note}{_MANAGE_NOTE}"]
        if d.calendar_url:
            text_lines.append(f"Add to Google Calendar: {d.calendar_url}")
        return "\n".join(text_lines)

    def _rows(self, facts: ExamFacts, copy: KindCopy, invite: str, when: str, end: datetime | None,
              zone: Zone) -> list[tuple[str, str, str]]:
        """(label, html value, plain value)."""
        room = (f'<span style="font:700 18px/1.2 Consolas,Menlo,monospace;letter-spacing:1px">'
                f'{esc(facts.display_id)}</span>')
        start_text = when or "When you start it from the dashboard"
        end_text = format_when(end, zone) if end else (
            "When you end it from the dashboard" if not facts.timed else "Duration after the start")
        duration = f"{facts.duration_minutes} minutes" if facts.timed else "Untimed"
        paper = paper_summary(facts)
        languages = language_list(facts)
        rows = [("Room ID", room, facts.display_id)]
        if invite:
            rows.append(("Exam link", f'<a href="{esc(invite)}" style="color:#15803d;word-break:break-all">'
                                      f'{esc(invite)}</a>', invite))
        rows += [(copy.start_label, esc(start_text), start_text), ("Ends", esc(end_text), end_text),
                 ("Duration", esc(duration), duration), ("Question paper", esc(paper), paper)]
        if languages:
            rows.append(("Languages", esc(languages), languages))
        if facts.proctored:
            summary = proctoring_summary(facts)
            rows.append(("Proctoring", esc(summary), summary))
        return rows

    def _student_message(self, facts: ExamFacts, copy: KindCopy, invite: str, when: str) -> str:
        lines = [f"📝 {facts.title} — CodeLeaf assessment", ""] + copy.student_lines(when)
        lines += [invite or "Enter the Room ID on the CodeLeaf Exam portal.", f"Room ID: {facts.display_id}"]
        if facts.timed:
            lines.append(f"Duration: {facts.duration_minutes} minutes")
        lines += ["", "Rules:"] + [f"• {rule}" for rule in guidelines(facts)]
        return "\n".join(lines)

    def _calendar(self, facts: ExamFacts, invite: str, start: datetime, end: datetime | None,
                  now: datetime) -> tuple[str, str]:
        """(Google Calendar link, .ics text) for the exam's start."""
        event = CalendarInvite(title=f"{facts.title} (CodeLeaf exam)",
                               details=f"Join: {invite or 'CodeLeaf Exam portal'}\nRoom ID: {facts.display_id}",
                               start=start, end=end or start + timedelta(hours=1), url=invite,
                               uid=f"exam-{facts.room_id}-{int(start.timestamp())}@codeleaf")
        return event.google_url(), event.ics(now)

    def _footer(self) -> str:
        links = " &nbsp;·&nbsp; ".join(f'<a href="{esc(url)}" style="color:{MUTED}">{esc(label)}</a>'
                                       for label, url in self._links.support())
        return (f"<div>{links}</div>" if links else "") + f'<div style="margin-top:6px">{esc(_FOOTER_NOTE)}</div>'


def _row_html(label: str, value_html: str) -> str:
    return (f'<tr><td style="padding:9px 0;border-bottom:1px solid {LINE};color:{MUTED};font-size:13px;width:140px;'
            f'vertical-align:top">{esc(label)}</td><td style="padding:9px 0;border-bottom:1px solid {LINE};'
            f'color:{INK};font-size:14px">{value_html}</td></tr>')

