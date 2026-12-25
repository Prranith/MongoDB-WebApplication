/**
 * Loads marked from the CDN on first use and returns a safe renderer.
 * The output of marked is additionally filtered through an element and
 * attribute allowlist before it reaches the page.
 */
import { loadScript } from '../../../core/assets.js';
import { createMarkdownRenderer, plainToHtml, safeUrl } from '../domain/markdown.js';

const MARKED_URL = 'https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js';
const ALLOWED = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'CODE', 'PRE', 'UL', 'OL', 'LI', 'A', 'BLOCKQUOTE',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'HR', 'DEL', 'SPAN']);
const ATTRIBUTES = { A: ['href', 'title', 'target', 'rel'], CODE: ['class'], TH: ['align'], TD: ['align'] };

let rendererPromise = null;

/** @returns {Promise<(text: string) => string>} */
export function markdownRenderer() {
  if (!rendererPromise) {
    rendererPromise = loadScript(MARKED_URL)
      .then(() => createMarkdownRenderer(window.marked))
      .catch(() => {
        rendererPromise = null; // try the CDN again next time
        return plainToHtml;
      });
  }
  return rendererPromise;
}

/** Remove anything outside the allowlist (defence in depth on top of the renderer). */
export function sanitize(markup) {
  const template = document.createElement('template');
  template.innerHTML = String(markup ?? '');
  const walk = (node) => {
    for (const child of [...node.children]) {
      if (!ALLOWED.has(child.tagName)) {
        child.replaceWith(document.createTextNode(child.textContent ?? ''));
        continue;
      }
      const allowed = ATTRIBUTES[child.tagName] ?? [];
      for (const attr of [...child.attributes]) if (!allowed.includes(attr.name)) child.removeAttribute(attr.name);
      if (child.tagName === 'A') {
        const url = safeUrl(child.getAttribute('href'));
        if (url) {
          child.setAttribute('target', '_blank');
          child.setAttribute('rel', 'noopener noreferrer');
        } else child.removeAttribute('href');
      }
      walk(child);
    }
  };
  walk(template.content);
  return template.innerHTML;
}
