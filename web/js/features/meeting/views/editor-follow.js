/**
 * The read-only follow view of someone's shared editor, shown on the stage.
 * It is a separate editor (createCodeEditor) — your own workspace is never
 * touched. It follows the sharer's file, cursor line and scroll position.
 */
import { html, raw } from '../../../core/dom.js';
import { LANGUAGES, createCodeEditor } from '../../../ui/code-editor.js';
import { describeSnapshot, hashText } from '../model/editor-share.js';
import { ICONS } from './icons.js';

const languageLabel = (key) => LANGUAGES[key]?.label ?? key;

export class EditorFollowView {
  #root;
  #editor = null;
  #hash = '';
  #cursorLine = -1;

  /** @param {HTMLElement} host the stage element to render into */
  constructor(host) {
    this.#root = document.createElement('div');
    this.#root.className = 'meeting-follow';
    this.#root.innerHTML = html`
      <div class="meeting-follow-bar">
        <span class="meeting-follow-live" aria-hidden="true"></span>
        <span class="meeting-follow-title"></span>
        <span class="meeting-follow-meta"></span>
        <span class="meeting-follow-readonly">READ ONLY</span>
        <button type="button" class="btn btn-sm btn-secondary" data-action="unfollow" title="Stop following (the share continues)">Stop following</button>
      </div>
      <div class="meeting-follow-editor"></div>
      <div class="meeting-follow-wait">${raw(ICONS.editor)}<span>Waiting for the shared file…</span></div>`;
    host.appendChild(this.#root);
  }

  get element() {
    return this.#root;
  }

  /**
   * @param {{fileName, language, content, cursor, scroll, truncated}|null} view
   * @param {string} sharerName
   */
  render(view, sharerName) {
    this.#root.querySelector('.meeting-follow-title').textContent = `Following ${sharerName}`;
    this.#root.querySelector('.meeting-follow-meta').textContent = describeSnapshot(view, languageLabel);
    this.#root.classList.toggle('is-waiting', !view);
    if (!view) return;
    const editor = this.#ensureEditor(view.language);
    if (editor.language !== view.language) editor.setLanguage(view.language);
    const hash = hashText(view.content);
    if (hash !== this.#hash) {
      this.#hash = hash;
      editor.value = view.content;
      this.#cursorLine = -1; // a new document drops the old line marks
    }
    this.#follow(editor.cm, view);
  }

  destroy() {
    this.#editor?.destroy();
    this.#editor = null;
    this.#root.remove();
  }

  #ensureEditor(language) {
    if (!this.#editor) {
      const host = this.#root.querySelector('.meeting-follow-editor');
      this.#editor = createCodeEditor(host, { language, readOnly: true });
    }
    return this.#editor;
  }

  #follow(cm, view) {
    const last = cm.lineCount() - 1;
    const line = Math.min(view.cursor.line, last);
    if (this.#cursorLine !== line) {
      if (this.#cursorLine >= 0 && this.#cursorLine <= last) cm.removeLineClass(this.#cursorLine, 'background', 'meeting-follow-cursor');
      cm.addLineClass(line, 'background', 'meeting-follow-cursor');
      this.#cursorLine = line;
    }
    cm.scrollTo(view.scroll.left, view.scroll.top);
    const info = cm.getScrollInfo();
    const top = cm.heightAtLine(line, 'local');
    if (top < info.top || top > info.top + info.clientHeight - 20) cm.scrollIntoView({ line, ch: 0 }, 40);
  }
}
