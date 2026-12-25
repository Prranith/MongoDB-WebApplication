/**
 * Browser-side proctoring for the exam paper: fullscreen enforcement and
 * exits, tab switches, and copy/paste/context-menu/drop blocking. Violations
 * are reported through `report`; the server counts them (de-duplicating
 * bursts) and removes the student at the limit.
 */
import { ExitDebouncer, PasteGuard, violationFor } from '../model/proctoring.js';

const EDITOR = '.CodeMirror, [data-exam-editor]';

export class Proctor {
  #settings;
  #report;
  #onFullscreenChange;
  #editorSelection;
  #exits = new ExitDebouncer({ windowMs: 2000 });
  #pastes = new PasteGuard({ windowMs: 1500 });
  #menus = new ExitDebouncer({ windowMs: 1500 });
  #listeners = [];
  #active = false;

  /**
   * @param {{
   *   settings: object,
   *   report: (type: 'fullscreen_exit'|'copy_paste') => void,
   *   onFullscreenChange?: (isFullscreen: boolean) => void,
   *   editorSelection?: () => string,
   * }} options
   */
  constructor({ settings, report, onFullscreenChange = () => {}, editorSelection = () => '' }) {
    this.#settings = { ...settings };
    this.#report = report;
    this.#onFullscreenChange = onFullscreenChange;
    this.#editorSelection = editorSelection;
  }

  /** True when the page is in fullscreen (or fullscreen is not required). */
  get satisfied() {
    return !this.#settings.fullscreenRequired || Boolean(document.fullscreenElement);
  }

  /** Live settings changes (limits, or rules if the mentor edited them before start). */
  update(settings) {
    this.#settings = { ...this.#settings, ...settings };
    this.#onFullscreenChange(Boolean(document.fullscreenElement));
  }

  /** Enter fullscreen; must run from a user gesture. Resolves false if the browser refused. */
  async enterFullscreen() {
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      return true;
    } catch {
      return false;
    }
  }

  start() {
    if (this.#active) return;
    this.#active = true;
    this.#listen(document, 'fullscreenchange', () => this.#fullscreenChanged());
    this.#listen(document, 'visibilitychange', () => { if (document.hidden) this.#flag('tab-hidden'); });
    this.#listen(document, 'copy', (event) => this.#copied(event), true);
    this.#listen(document, 'cut', (event) => this.#copied(event), true);
    this.#listen(document, 'paste', (event) => this.#paste(event), true);
    this.#listen(document, 'drop', (event) => this.#block(event, 'drop'), true);
    this.#listen(document, 'contextmenu', (event) => this.#block(event, 'context-menu'), true);
    this.#onFullscreenChange(Boolean(document.fullscreenElement));
  }

  /** Remove every listener and leave fullscreen if we entered it. */
  stop({ exitFullscreen = true } = {}) {
    this.#active = false;
    for (const [target, type, handler, capture] of this.#listeners) target.removeEventListener(type, handler, capture);
    this.#listeners = [];
    if (exitFullscreen && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }

  #listen(target, type, handler, capture = false) {
    target.addEventListener(type, handler, capture);
    this.#listeners.push([target, type, handler, capture]);
  }

  #fullscreenChanged() {
    const full = Boolean(document.fullscreenElement);
    this.#onFullscreenChange(full);
    if (!full) this.#flag('fullscreen-exit');
  }

  /** Leaving fullscreen by switching tabs fires both events: count it once. */
  #flag(event) {
    const type = violationFor(event, this.#settings);
    if (type && this.#exits.shouldReport(Date.now())) this.#report(type);
  }

  #copied(event) {
    if (!this.#settings.blockCopyPaste) return;
    const fromEditor = Boolean(event.target?.closest?.(EDITOR));
    const text = fromEditor ? this.#editorSelection() : String(globalThis.getSelection?.() ?? '');
    this.#pastes.copied(text, fromEditor);
  }

  #paste(event) {
    if (!this.#settings.blockCopyPaste) return;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    const decision = this.#pastes.paste(text, Date.now());
    if (decision.allow) return;
    event.preventDefault();
    event.stopPropagation();
    if (decision.report) this.#report('copy_paste');
  }

  /** Context menus are only blocked; dropping dragged-in text counts as a paste. */
  #block(event, kind) {
    const type = violationFor(kind, this.#settings);
    if (!type) return;
    event.preventDefault();
    event.stopPropagation();
    if (kind === 'drop' && this.#menus.shouldReport(Date.now())) this.#report(type);
  }
}
