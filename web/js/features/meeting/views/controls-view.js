/**
 * The floating control bar (Teams-style): people, chat, hand, more (reactions,
 * layout, fullscreen, copy id/link), camera, mic, screen, editor, minimize,
 * and the Leave split button (leave / end for everyone).
 */
import { html, on, raw } from '../../../core/dom.js';
import { ICONS, REACTIONS } from './icons.js';

const KEYS = ['mic', 'cam', 'screen', 'editorSharing', 'hand', 'panel', 'unread', 'isHost', 'mini', 'participants'];

const controlsMarkup = () => html`
      <div class="meeting-controls-bar" role="toolbar" aria-label="Meeting controls">
        <button type="button" class="meeting-ctrl" data-action="participants" title="Participants (P)">${raw(ICONS.people)}</button>
        <button type="button" class="meeting-ctrl" data-action="chat" title="Chat (C)">${raw(ICONS.chat)}<span class="meeting-ctrl-badge" hidden></span></button>
        <button type="button" class="meeting-ctrl" data-action="hand" title="Raise hand (H)"><span class="meeting-hand-emoji" aria-hidden="true">✋</span></button>
        <div class="meeting-menu-wrap">
          <button type="button" class="meeting-ctrl" data-action="more" aria-haspopup="menu" aria-expanded="false" title="More actions">${raw(ICONS.more)}</button>
          <div class="meeting-menu" data-menu="more" role="menu" hidden>
            <div class="meeting-menu-title">Reactions</div>
            <div class="meeting-menu-emojis">
              ${REACTIONS.map(([emoji, label]) => html`<button type="button" class="meeting-emoji" data-action="react" data-emoji="${emoji}" title="${label}" data-rate-limited>${emoji}</button>`)}
            </div>
            <div class="meeting-menu-sep"></div>
            <button type="button" class="meeting-menu-item" role="menuitem" data-action="layout">Switch layout</button>
            <button type="button" class="meeting-menu-item" role="menuitem" data-action="fullscreen">Fullscreen (F)</button>
            <button type="button" class="meeting-menu-item" role="menuitem" data-action="copy-id">Copy meeting ID</button>
            <button type="button" class="meeting-menu-item" role="menuitem" data-action="copy-link">Copy invite link</button>
          </div>
        </div>
        <span class="meeting-ctrl-divider" aria-hidden="true"></span>
        <button type="button" class="meeting-ctrl" data-action="camera" title="Camera (V)">${raw(ICONS.camera)}</button>
        <button type="button" class="meeting-ctrl" data-action="mic" title="Microphone (M)">${raw(ICONS.mic)}</button>
        <button type="button" class="meeting-ctrl" data-action="screen" title="Share screen (S)">${raw(ICONS.screen)}</button>
        <button type="button" class="meeting-ctrl" data-action="editor" title="Share your CodeLeaf editor (E)">${raw(ICONS.editor)}</button>
        <button type="button" class="meeting-ctrl" data-action="minimize" title="Minimize: keep the call while you use CodeLeaf">${raw(ICONS.minimize)}</button>
      </div>
      <div class="meeting-leave-wrap">
        <button type="button" class="meeting-leave" data-action="leave" title="Leave meeting">${raw(ICONS.phone)}<span>Leave</span></button>
        <button type="button" class="meeting-leave-more" data-action="leave-menu" aria-haspopup="menu" aria-expanded="false" title="More leave options">${raw(ICONS.chevron)}</button>
        <div class="meeting-menu meeting-menu-leave" data-menu="leave" role="menu" hidden>
          <button type="button" class="meeting-menu-item" role="menuitem" data-action="leave">Leave meeting</button>
          <button type="button" class="meeting-menu-item is-danger" role="menuitem" data-action="end">End meeting for everyone</button>
        </div>
      </div>`;

export class ControlsView {
  #host;
  #call;
  #offs = [];

  /**
   * @param {HTMLElement} host
   * @param {ReturnType<typeof import('../controller/call-read-model.js').createCallReadModel>} call  the call's read model
   * @param {object} actions dock actions
   */
  constructor(host, call, actions) {
    this.#host = host;
    this.#call = call;
    host.innerHTML = controlsMarkup();
    for (const [action, handler] of Object.entries(this.#buttonHandlers(actions))) {
      this.#offs.push(on(host, 'click', `[data-action="${action}"]`, handler));
    }
    const outside = (event) => { if (!event.target.closest?.('.meeting-menu-wrap, .meeting-leave-wrap')) this.closeMenus(); };
    document.addEventListener('click', outside);
    this.#offs.push(() => document.removeEventListener('click', outside), call.store.watch(KEYS, () => this.update()));
    this.update();
  }

  /** data-action -> click handler (a new control is one entry). Menu items close the menus first. */
  #buttonHandlers(actions) {
    const fromMenu = (run) => (event, button) => { this.closeMenus(); run(button); };
    return {
      participants: () => actions.togglePanel('participants'),
      chat: () => actions.togglePanel('chat'),
      hand: () => actions.toggleHand(),
      more: (event) => { event.stopPropagation(); this.#toggleMenu('more'); },
      'leave-menu': (event) => { event.stopPropagation(); this.#toggleMenu('leave'); },
      react: fromMenu((button) => actions.react(button.dataset.emoji)),
      layout: fromMenu(() => actions.switchLayout()),
      fullscreen: fromMenu(() => actions.fullscreen()),
      'copy-id': fromMenu(() => actions.copyId()),
      'copy-link': fromMenu(() => actions.copyLink()),
      camera: () => actions.toggleCamera(),
      mic: () => actions.toggleMic(),
      screen: () => actions.toggleScreen(),
      editor: () => actions.toggleEditorShare(),
      minimize: () => actions.toggleMini(),
      leave: fromMenu(() => actions.leave()),
      end: fromMenu(() => actions.endForEveryone()),
    };
  }

  /** Reflect the call state on the buttons. */
  update() {
    const s = this.#call.store.state;
    const host = this.#host;
    const set = (action, { active, off, label, hidden } = {}) => {
      const button = host.querySelector(`.meeting-controls-bar [data-action="${action}"]`);
      if (!button) return;
      if (active !== undefined) { button.classList.toggle('is-active', active); button.setAttribute('aria-pressed', String(active)); }
      if (off !== undefined) button.classList.toggle('is-off', off);
      if (label) { button.title = label; button.setAttribute('aria-label', label); }
      if (hidden !== undefined) button.hidden = hidden;
    };
    set('mic', { off: !s.mic, label: s.mic ? 'Mute microphone (M)' : 'Unmute microphone (M)' });
    set('camera', { off: !s.cam, label: s.cam ? 'Turn camera off (V)' : 'Turn camera on (V)' });
    set('screen', { active: s.screen, label: s.screen ? 'Stop presenting (S)' : 'Share screen (S)' });
    set('editor', { active: s.editorSharing, hidden: !this.#call.editorAvailable(),
      label: s.editorSharing ? 'Stop sharing your editor (E)' : 'Share your CodeLeaf editor (E)' });
    set('hand', { active: s.hand, label: s.hand ? 'Lower hand (H)' : 'Raise hand (H)' });
    set('chat', { active: s.panel === 'chat' });
    set('participants', { active: s.panel === 'participants', label: `Participants (${Object.keys(s.participants).length + 1}) (P)` });
    set('minimize', { label: s.mini ? 'Restore the meeting' : 'Minimize: keep the call while you use CodeLeaf' });
    const minimize = host.querySelector('[data-action="minimize"]');
    if (minimize.dataset.mini !== String(s.mini)) {
      minimize.dataset.mini = String(s.mini);
      minimize.innerHTML = s.mini ? ICONS.restore : ICONS.minimize;
    }
    host.querySelector('[data-action="hand"]').classList.toggle('is-hand-up', s.hand);
    const badge = host.querySelector('.meeting-ctrl-badge');
    badge.hidden = !s.unread;
    badge.textContent = s.unread > 9 ? '9+' : String(s.unread);
    host.querySelector('[data-action="end"]').hidden = !s.isHost;
  }

  closeMenus() {
    this.#host.querySelectorAll('[data-menu]').forEach((menu) => { menu.hidden = true; });
    this.#host.querySelectorAll('[aria-haspopup]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  }

  /** Whether a menu is open (Escape closes it first). */
  get menuOpen() {
    return [...this.#host.querySelectorAll('[data-menu]')].some((menu) => !menu.hidden);
  }

  destroy() {
    this.#offs.forEach((off) => off());
    this.#host.replaceChildren();
  }

  #toggleMenu(name) {
    const menu = this.#host.querySelector(`[data-menu="${name}"]`);
    const open = menu.hidden;
    this.closeMenus();
    menu.hidden = !open;
    const button = this.#host.querySelector(name === 'more' ? '[data-action="more"]' : '[data-action="leave-menu"]');
    button.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector('button')?.focus();
  }
}
