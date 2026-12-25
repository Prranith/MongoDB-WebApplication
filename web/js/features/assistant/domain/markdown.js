/**
 * Safe markdown for assistant answers (pure apart from the injected `marked`).
 * Raw HTML in the answer is escaped, links are limited to http(s)/mailto and
 * open in a new tab, images become links. Without marked, text is escaped and
 * line breaks kept.
 */
import { escapeHtml } from '../../../core/dom.js';

const SAFE_URL = /^(?:https?:|mailto:)/i;

/** A URL that is safe to put in href, or null. */
export function safeUrl(href) {
  const value = String(href ?? '').trim();
  return SAFE_URL.test(value) ? value : null;
}

/** Plain-text fallback: escaped, paragraphs and line breaks preserved. */
export function plainToHtml(text) {
  return String(text ?? '')
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

// marked < 13 passes (href, title, text); 13+ passes one token object.
const tokenArgs = (args) => (args[0] && typeof args[0] === 'object'
  ? { href: args[0].href, title: args[0].title, text: args[0].text, raw: args[0].raw ?? args[0].text }
  : { href: args[0], title: args[1], text: args[2], raw: args[0] });

/**
 * Build a renderer function around a loaded `marked` module.
 * @param {object|null} marked the global from the marked CDN build
 * @returns {(text: string) => string} safe HTML
 */
export function createMarkdownRenderer(marked) {
  if (!marked?.Marked) return plainToHtml;
  const instance = new marked.Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html(...args) {
        const raw = args[0] && typeof args[0] === 'object' ? args[0].text ?? args[0].raw : args[0];
        return escapeHtml(raw);
      },
      link(...args) {
        const { href, title, text } = tokenArgs(args);
        const url = safeUrl(href);
        const label = typeof text === 'string' ? text : escapeHtml(href);
        if (!url) return label;
        return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${escapeHtml(title)}"` : ''}>${label}</a>`;
      },
      image(...args) {
        const { href, text } = tokenArgs(args);
        const url = safeUrl(href);
        const label = escapeHtml(text || href || 'image');
        return url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
      },
    },
  });
  return (text) => {
    try {
      return instance.parse(String(text ?? ''), { async: false });
    } catch {
      return plainToHtml(text);
    }
  };
}
