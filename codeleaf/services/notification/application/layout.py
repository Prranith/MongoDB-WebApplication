# ruff: noqa: E501  (inline-styled email HTML reads best one element per line)
"""The CodeLeaf email layout shared by every message.

Inline images are referenced by content id: ``cid:codeleaf-wordmark`` (header)
and ``cid:codeleaf-logo`` (hero badge).
"""

from __future__ import annotations

import html
from dataclasses import dataclass

GREEN = "#15803d"
GREEN_DARK = "#14532d"
INK = "#1f2937"
MUTED = "#6b7280"
LINE = "#e5e7eb"
SOFT = "#f6f8f6"
PAGE = "#eef2ee"
FONT = "-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif"

LOGO_CID = "codeleaf-logo"
WORDMARK_CID = "codeleaf-wordmark"


@dataclass(frozen=True)
class Hero:
    pill: str
    pill_color: str
    eyebrow: str
    title: str
    subtitle: str = ""


def esc(value: object) -> str:
    return html.escape(str(value), quote=True)


def button(label: str, url: str, *, primary: bool = True) -> str:
    if not url:
        return ""
    style = (f"background:{GREEN};color:#ffffff;font-weight:700" if primary
             else f"border:1px solid {LINE};color:{INK}")
    return (f'<a href="{esc(url)}" style="display:inline-block;margin:6px 8px 0 0;padding:11px 18px;{style};'
            f'border-radius:6px;text-decoration:none;font-size:14px">{esc(label)}</a>')


def section(inner_html: str, *, padding: str = "18px 28px 6px") -> str:
    return f'<tr><td style="padding:{padding}">{inner_html}</td></tr>'


def heading(text: str) -> str:
    return (f'<div style="font:700 12px/1 Segoe UI,Arial,sans-serif;letter-spacing:.08em;color:{MUTED};'
            f'text-transform:uppercase;margin-bottom:8px">{esc(text)}</div>')


def callout(inner_html: str) -> str:
    return (f'<div style="background:{SOFT};border:1px solid {LINE};border-left:4px solid {GREEN};border-radius:8px;'
            f'padding:16px 18px;font-size:13px;line-height:1.6">{inner_html}</div>')


def page(*, subject: str, preheader: str, hero: Hero, sections: list[str], footer_html: str) -> str:
    subtitle = (f'<div style="margin-top:6px;font-size:13px;opacity:.85">{esc(hero.subtitle)}</div>'
                if hero.subtitle else "")
    return f"""<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{esc(subject)}</title></head>
<body style="margin:0;padding:0;background:{PAGE};font-family:{FONT};color:{INK}">
<div style="display:none;max-height:0;overflow:hidden">{esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{PAGE};padding:24px 12px"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid {LINE}">
  <tr><td style="padding:18px 28px;border-bottom:1px solid {LINE}"><img src="cid:{WORDMARK_CID}" width="128" alt="CodeLeaf" style="display:block;border:0;height:auto"></td></tr>
  <tr><td style="padding:28px;background:{GREEN_DARK};background-image:linear-gradient(135deg,{GREEN_DARK},{GREEN});color:#ffffff">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="vertical-align:middle">
      <span style="display:inline-block;padding:3px 9px;border-radius:999px;background:{hero.pill_color};color:{GREEN_DARK};font:700 11px/1.4 Segoe UI,Arial,sans-serif;letter-spacing:.08em">{esc(hero.pill)}</span>
      <div style="margin-top:12px;font-size:13px;opacity:.85">{esc(hero.eyebrow)}</div>
      <div style="margin-top:4px;font-size:24px;font-weight:700;line-height:1.25">{esc(hero.title)}</div>{subtitle}
    </td><td width="64" style="vertical-align:middle;text-align:right"><img src="cid:{LOGO_CID}" width="56" height="56" alt="" style="display:inline-block;border:0;border-radius:50%;background:#ffffff"></td></tr></table>
  </td></tr>
  {"".join(sections)}
  <tr><td style="padding:18px 28px;background:{SOFT};border-top:1px solid {LINE};font-size:12px;line-height:1.6;color:{MUTED}">{footer_html}</td></tr>
</table></td></tr></table></body></html>"""


def simple_page(*, title: str, body_html: str) -> str:
    """The layout used by ``Mailer.render_branded`` for short account emails."""
    return page(subject=title, preheader=title, hero=Hero(pill="CODELEAF", pill_color="#bbf7d0",
                                                          eyebrow="CodeLeaf", title=title),
                sections=[section(f'<div style="font-size:15px;line-height:1.6">{body_html}</div>',
                                  padding="24px 28px 18px")],
                footer_html="You are receiving this email because of activity on your CodeLeaf account.")
