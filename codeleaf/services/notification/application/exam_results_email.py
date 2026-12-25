"""The results email sent to the mentor once an exam ends.

Two CSV sheets (every student with proctoring flags, and only students with
no suspicious activity) plus, when a public URL is configured, a signed 24-hour link to
the full exam archive. The headline numbers come from the pure
``domain.results_sheet.ResultsStats``; this composer only renders them.
"""

from __future__ import annotations

from datetime import UTC, datetime

from codeleaf.contracts.exam import ExamResults, ResultRow
from codeleaf.contracts.notification import Attachment
from codeleaf.services.notification.application.composed import ComposedEmail
from codeleaf.services.notification.application.layout import (
    GREEN,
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
from codeleaf.services.notification.domain.model import ExamFacts
from codeleaf.services.notification.domain.results_sheet import (
    ResultsStats,
    display_number,
    flags,
    is_blocked,
    is_clean,
    results_csv,
)
from codeleaf.services.notification.domain.time_format import format_when

TOP_ROWS = 10


class ExamResultsEmail:
    def __init__(self, links: AppLinks) -> None:
        self._links = links

    def compose(self, facts: ExamFacts, results: ExamResults, *, mentor_name: str, ended_at: datetime) -> ComposedEmail:
        rows = list(results.rows)
        clean = [row for row in rows if is_clean(row)]
        stats = ResultsStats.of(rows)
        window = (f"{format_when(facts.started_at)} → {format_when(ended_at)}" if facts.started_at
                  else format_when(ended_at))
        subject = f"Results: “{facts.title}” — {len(rows)} student{'s' if len(rows) != 1 else ''}"
        first_name = (mentor_name or "there").split(" ")[0]
        archive = self._links.exam_archive(facts.room_id)
        intro = (f"Hi {first_name}, your exam has ended. Two results sheets are attached: results_all.csv (every "
                 "student, with proctoring flags) and results_clean.csv (only students with no suspicious activity).")

        sections = [
            section(f'<p style="margin:0;font-size:15px;line-height:1.6">{esc(intro)}</p>', padding="24px 28px 6px"),
            section(_stats_html(stats, results), padding="14px 28px"),
            section(heading(f"Top {min(TOP_ROWS, len(rows)) or ''} students") + _top_table(rows),
                    padding="10px 28px"),
        ]
        text = _text_lines(facts, stats, results, window, intro)
        if archive is not None:
            expires_text = format_when(datetime.fromtimestamp(archive.expires_at, UTC))
            sections.append(section(callout(
                '<div style="font-weight:700;font-size:15px;margin-bottom:4px">Full exam archive</div>'
                "Questions, every submission, proctoring events and the leaderboard, for playback or your records."
                f'<div style="margin-top:6px">{button("Download archive (.json)", archive.url)}</div>'
                f'<div style="margin-top:8px;color:#b45309"><b>This link expires {esc(expires_text)}</b> (24 hours), '
                "when the room data is deleted.</div>"), padding="18px 28px 8px"))
            text += ["", f"Download the full exam archive (expires {expires_text}):", archive.url]

        html_body = page(
            subject=subject, preheader=intro,
            hero=Hero(pill="COMPLETED", pill_color="#e5e7eb", eyebrow="Exam results", title=facts.title,
                      subtitle=f"Room {facts.display_id} · {window}"),
            sections=sections,
            footer_html=("“Flags” count fullscreen exits and copy/paste attempts. A clean student has no flags and was "
                         "never blocked.<br>"
                         "You are receiving this because you hosted this exam on CodeLeaf."))
        return ComposedEmail(subject=subject, html=html_body, text="\n".join(text),
                             attachments=_attachments(rows, clean, results.max_score))


def _stats_html(stats: ResultsStats, results: ExamResults) -> str:
    return ('<table role="presentation" width="100%" cellpadding="0" cellspacing="6"><tr>'
            + _stat("Students", stats.students) + _stat("Clean", stats.clean, GREEN)
            + _stat("Flagged", stats.flagged, "#b45309") + _stat("Blocked", stats.blocked, "#b91c1c")
            + "</tr><tr>" + _stat("Average", stats.average) + _stat("Top score", stats.top)
            + _stat("Max marks", display_number(results.max_score)) + _stat("Questions", results.question_count)
            + "</tr></table>")


def _text_lines(facts: ExamFacts, stats: ResultsStats, results: ExamResults, window: str, intro: str) -> list[str]:
    return [f"EXAM RESULTS — {facts.title}", f"Room {facts.display_id} · {window}", "", intro, "",
            f"Students: {stats.students}   Clean: {stats.clean}   Flagged: {stats.flagged}   "
            f"Blocked: {stats.blocked}",
            f"Average: {stats.average}   Top score: {stats.top}   Max marks: {display_number(results.max_score)}"]


def _attachments(rows: list[ResultRow], clean: list[ResultRow], max_score: float) -> tuple[Attachment, ...]:
    return (Attachment("results_all.csv", results_csv(rows, max_score), "text/csv"),
            Attachment("results_clean.csv", results_csv(clean, max_score), "text/csv"))


def _stat(label: str, value: object, color: str = INK) -> str:
    return (f'<td style="padding:12px 8px;text-align:center;border:1px solid {LINE};border-radius:8px">'
            f'<div style="font-size:22px;font-weight:700;color:{color}">{esc(value)}</div>'
            f'<div style="font-size:11px;color:{MUTED};letter-spacing:.06em;text-transform:uppercase">{esc(label)}'
            "</div></td>")


def _proctoring_label(row) -> str:
    if is_blocked(row):
        return "Blocked"
    return f"{flags(row)} flags" if flags(row) else "Clean"


def _top_table(rows: list) -> str:
    if not rows:
        return f'<div style="color:{MUTED};font-size:13px">No students joined this exam.</div>'
    cell = f"padding:7px 6px;border-bottom:1px solid {LINE}"
    body = "".join(
        f'<tr><td style="{cell};color:{MUTED}">{esc(row.rank)}</td>'
        f'<td style="{cell}">{esc(row.name)}<div style="font-size:11px;color:{MUTED}">{esc(row.roll_no)}</div></td>'
        f'<td style="{cell};text-align:right;font-weight:700">{esc(display_number(row.score))}</td>'
        f'<td style="{cell};text-align:right;color:{GREEN if is_clean(row) else "#b91c1c"}">'
        f'{_proctoring_label(row)}</td></tr>'
        for row in rows[:TOP_ROWS])
    header = "".join(f'<th align="{align}" style="padding:6px;color:{MUTED};font-size:11px">{label}</th>'
                     for label, align in (("#", "left"), ("STUDENT", "left"), ("SCORE", "right"),
                                          ("PROCTORING", "right")))
    return (f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;'
            f'color:{INK}"><tr>{header}</tr>{body}</table>')
