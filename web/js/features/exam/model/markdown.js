/**
 * A small, safe Markdown renderer for question text and MCQ options.
 *
 * Everything is HTML-escaped first and only a fixed set of constructs is
 * turned into markup, so question text can never inject script or attributes.
 * Supported: paragraphs, line breaks, # headings, **bold**, *italic* or _italic_,
 * `code`, ``` fenced blocks ```, - / 1. lists, > quotes, --- rules,
 * [links](https://…) and [media:<id>] images.
 */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text) => String(text ?? '').replace(/[&<>"']/g, (ch) => ESC[ch]);
const MEDIA_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SAFE_URL = /^(https?:\/\/|\/)[^\s"'<>]*$/i;

/** The <img> for a [media:id] token (unknown ids still render from the media API). */
function mediaTag(id, media) {
  if (!MEDIA_ID.test(id)) return escape(`[media:${id}]`);
  const ref = media[id] ?? {};
  const url = ref.url && SAFE_URL.test(ref.url) ? ref.url : `/api/v1/media/${id}`;
  return `<img class="exam-md-img" loading="lazy" src="${escape(url)}" alt="${escape(ref.name || 'Question image')}"/>`;
}

/** Inline constructs inside one block of text. */
function inline(text, media) {
  const codes = [];
  let out = escape(text).replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    .replace(/\[media:([^\]\s]+)\]/g, (_, id) => mediaTag(id, media))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, url) => {
      const href = url.replace(/&amp;/g, '&');
      return SAFE_URL.test(href) ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : match;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

const BLOCK_START = /^(```|#{1,6}\s|>\s?|\s*[-*+]\s+|\s*\d+[.)]\s+|(-{3,}|\*{3,})\s*$)/;

/**
 * @param {string} source
 * @param {{media?: Record<string, {url?: string, name?: string}>}} [options]
 * @returns {string} safe HTML
 */
export function renderMarkdown(source, { media = {} } = {}) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const html = [];
  let i = 0;
  const collect = (test, map) => {
    const items = [];
    while (i < lines.length && test(lines[i])) items.push(map(lines[i++]));
    return items;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const fence = line.match(/^```\s*([\w+-]*)\s*$/);
    if (fence) {
      i += 1;
      const code = collect((l) => !/^```\s*$/.test(l), (l) => l);
      i += 1;
      html.push(`<pre class="exam-md-pre"><code>${escape(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = Math.min(6, heading[1].length + 2);
      html.push(`<h${level}>${inline(heading[2], media)}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { html.push('<hr/>'); i += 1; continue; }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = collect((l) => /^\s*[-*+]\s+/.test(l), (l) => `<li>${inline(l.replace(/^\s*[-*+]\s+/, ''), media)}</li>`);
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = collect((l) => /^\s*\d+[.)]\s+/.test(l), (l) => `<li>${inline(l.replace(/^\s*\d+[.)]\s+/, ''), media)}</li>`);
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quoted = collect((l) => /^>\s?/.test(l), (l) => inline(l.replace(/^>\s?/, ''), media));
      html.push(`<blockquote>${quoted.join('<br/>')}</blockquote>`);
      continue;
    }
    const paragraph = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i])) paragraph.push(lines[i++]);
    html.push(`<p>${paragraph.map((l) => inline(l, media)).join('<br/>')}</p>`);
  }
  return html.join('');
}

/** Media refs keyed by id, from a question's `media` list. */
export const mediaMap = (question) => Object.fromEntries((question?.media ?? []).filter((m) => m?.id).map((m) => [m.id, m]));
