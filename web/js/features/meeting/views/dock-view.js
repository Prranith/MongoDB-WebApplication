/**
 * The meeting dock: the call UI in the persistent layer (ctx.dock), so the
 * call survives navigation. Full mode covers the app; mini mode is a small
 * window in the corner while you keep working. After the call it shows the
 * exit card until dismissed.
 *
 * It renders from the call's read model (Facade) and acts only through the
 * injected dock actions (Command), so it never reaches into the call.
 */
import { html, on, raw } from '../../../core/dom.js';
import { formatElapsed, participantCountLabel } from '../model/format.js';
import { ControlsView } from './controls-view.js';
import { ChatPanel } from './chat-panel.js';
import { ICONS } from './icons.js';
import { ParticipantsPanel } from './participants-panel.js';
import { StageView } from './stage-view.js';

const SHORTCUTS = {
  m: (a) => a.toggleMic(), v: (a) => a.toggleCamera(), s: (a) => a.toggleScreen(), e: (a) => a.toggleEditorShare(),
  c: (a) => a.togglePanel('chat'), h: (a) => a.toggleHand(), p: (a) => a.togglePanel('participants'), f: (a) => a.fullscreen(),
};

const typingIn = (target) => target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');

const dockMarkup = () => html`
      <header class="meeting-topbar">
        <div class="meeting-topbar-left">
          <span class="meeting-count"></span>
          <span class="meeting-timer">00:00</span>
          <span class="meeting-offline" role="status" hidden>Reconnecting…</span>
        </div>
        <div class="meeting-identity">
          <span class="meeting-title"></span>
          <button type="button" class="meeting-room-label" data-action="copy-id" title="Copy meeting ID"></button>
        </div>
        <div class="meeting-topbar-right">
          <button type="button" class="meeting-icon-btn meeting-restore" data-action="toggle-mini" title="Restore the meeting">${raw(ICONS.restore)}</button>
        </div>
      </header>
      <div class="meeting-body">
        <div class="meeting-area"></div>
        <aside class="meeting-side" hidden></aside>
      </div>
      <nav class="meeting-controls"></nav>
      <div class="meeting-audio" hidden></div>
      <div class="meeting-joining" role="status"><span class="spinner"></span><span>Joining the meeting…</span></div>
      <div class="meeting-exit" hidden>
        <div class="meeting-exit-card">
          <div class="meeting-exit-mark" aria-hidden="true">✓</div>
          <h2 class="meeting-exit-title"></h2>
          <p class="meeting-exit-message"></p>
          <button type="button" class="btn btn-primary" data-action="dismiss">Return to CodeLeaf</button>
        </div>
      </div>`;

export class DockView {
  #root;
  #call;
  #actions;
  #stage = null;
  #controls = null;
  #panel = null;
  #panelName = null;
  #clock = null;
  #offs = [];

  /**
   * @param {HTMLElement} dock  ctx.dock
   * @param {ReturnType<typeof import('../controller/call-read-model.js').createCallReadModel>} call  the call's read model
   * @param {object} actions  the dock actions (commands bound to the browser UI)
   * @param {object} deps
   * @param {() => void} deps.onDismiss  the exit card was dismissed
   */
  constructor(dock, call, actions, { onDismiss }) {
    this.#call = call;
    this.#actions = actions;
    this.#root = document.createElement('section');
    this.#root.className = 'meeting-dock';
    this.#root.setAttribute('aria-label', 'Meeting');
    this.#root.innerHTML = dockMarkup();
    dock.appendChild(this.#root);
    this.#offs.push(
      on(this.#root, 'click', '[data-action="copy-id"]', () => this.#actions.copyId()),
      on(this.#root, 'click', '[data-action="toggle-mini"]', () => this.#actions.toggleMini()),
      on(this.#root, 'click', '[data-action="dismiss"]', () => onDismiss()),
      call.store.watch(['phase'], () => this.#renderPhase()),
      call.store.watch(['mini', 'panel'], () => this.#renderMode()),
      call.store.watch(['participants', 'title', 'display', 'offline', 'signalling'], () => this.#renderTopbar()),
    );
    const onKey = (event) => this.#onKey(event);
    document.addEventListener('keydown', onKey);
    this.#offs.push(() => document.removeEventListener('keydown', onKey));
    this.#renderPhase();
    this.#renderTopbar();
    this.#renderMode();
  }

  destroy() {
    this.#teardownCallUi();
    this.#offs.forEach((off) => off());
    this.#root.remove();
  }

  #renderPhase() {
    const { phase, exit } = this.#call.store.state;
    this.#root.dataset.phase = phase;
    this.#root.querySelector('.meeting-joining').hidden = phase !== 'joining' && phase !== 'idle';
    if (phase === 'live' && !this.#stage) this.#buildCallUi();
    if (phase === 'ended') {
      this.#teardownCallUi();
      const card = this.#root.querySelector('.meeting-exit');
      card.hidden = !exit;
      if (exit) {
        card.querySelector('.meeting-exit-title').textContent = exit.title;
        card.querySelector('.meeting-exit-message').textContent = exit.message;
        card.querySelector('[data-action="dismiss"]').focus();
      }
    }
  }

  #buildCallUi() {
    const call = this.#call;
    this.#stage = new StageView(this.#root.querySelector('.meeting-area'), this.#root.querySelector('.meeting-audio'), call, this.#actions);
    this.#controls = new ControlsView(this.#root.querySelector('.meeting-controls'), call, this.#actions);
    this.#clock = setInterval(() => this.#tick(), 1000);
    this.#tick();
    this.#renderMode();
  }

  #teardownCallUi() {
    clearInterval(this.#clock);
    this.#clock = null;
    this.#panel?.destroy();
    this.#panel = null;
    this.#panelName = null;
    this.#stage?.destroy();
    this.#stage = null;
    this.#controls?.destroy();
    this.#controls = null;
  }

  #renderMode() {
    const { mini, panel, phase } = this.#call.store.state;
    this.#root.classList.toggle('is-mini', mini);
    const side = this.#root.querySelector('.meeting-side');
    const wanted = phase === 'live' && !mini ? panel : null;
    if (wanted !== this.#panelName) {
      this.#panel?.destroy();
      this.#panel = null;
      this.#panelName = wanted;
      if (wanted === 'chat') {
        this.#panel = new ChatPanel(side, this.#call, this.#actions);
        this.#panel.focus();
      } else if (wanted === 'participants') {
        this.#panel = new ParticipantsPanel(side, this.#call, this.#actions);
      }
    }
    side.hidden = !this.#panel;
    this.#stage?.schedule();
  }

  #renderTopbar() {
    const s = this.#call.store.state;
    this.#root.querySelector('.meeting-count').textContent = participantCountLabel(Object.keys(s.participants).length + 1);
    this.#root.querySelector('.meeting-title').textContent = s.title;
    this.#root.querySelector('.meeting-room-label').textContent = `ID: ${s.display}`;
    this.#root.querySelector('.meeting-offline').hidden = !(s.offline || !s.signalling);
  }

  #tick() {
    const { startedAt } = this.#call.store.state;
    this.#root.querySelector('.meeting-timer').textContent = formatElapsed(startedAt ? Date.now() - startedAt : 0);
  }

  #onKey(event) {
    const s = this.#call.store.state;
    if (s.phase !== 'live' || s.mini || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector('.dialog-backdrop')) return;
    if (event.key === 'Escape') {
      if (this.#controls?.menuOpen) this.#controls.closeMenus();
      else if (s.panel) this.#actions.closePanel();
      else return;
      event.preventDefault();
      return;
    }
    if (typingIn(event.target) || event.repeat) return;
    const shortcut = SHORTCUTS[event.key.toLowerCase()];
    if (!shortcut) return;
    event.preventDefault();
    shortcut(this.#actions);
  }
}
