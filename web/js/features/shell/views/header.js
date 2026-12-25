/**
 * The global header in #app-header: brand, navigation from the "shell.nav"
 * registry, and the account slot (Sign in, or the user menu).
 *
 * The header never talks to the identity API itself: it reads ctx.session and
 * asks the auth feature through events ("auth:required", "auth:signout").
 */
import { $, html, on, raw, render } from '../../../core/dom.js';
import { activeNavId } from '../model/nav-registry.js';
import { avatarMarkup, guardAvatarImages } from './avatar.js';
import { APP_EVENTS } from '../../../contracts/events.js';

const BRAND = '/assets/branding';

export class ShellHeader {
  #host;
  #nav;
  #session;
  #events;
  #authEnabled;
  #path = location.pathname;
  #menuOpen = false;
  #disposers = [];

  /**
   * @param {HTMLElement} host #app-header
   * @param {object} deps
   * @param {import('../model/nav-registry.js').NavRegistry} deps.nav
   * @param {import('../../../core/store.js').Store} deps.session
   * @param {import('../../../core/events.js').EventBus} deps.events
   * @param {() => boolean} deps.authEnabled whether the auth feature is running
   */
  constructor(host, { nav, session, events, authEnabled }) {
    this.#host = host;
    this.#nav = nav;
    this.#session = session;
    this.#events = events;
    this.#authEnabled = authEnabled;
  }

  /** Render the frame once and keep it in sync with navigation and session. */
  mount() {
    render(this.#host, html`
      <div class="shell-header">
        <a class="shell-brand" href="/" aria-label="CodeLeaf home">
          <img class="shell-brand-emblem" src="${BRAND}/codeleaf-emblem.png" alt="" width="26" height="26"/>
          <img class="shell-brand-wordmark" src="${BRAND}/codeleaf-wordmark.png" alt="CodeLeaf" width="112" height="30"/>
        </a>
        <nav class="shell-nav" aria-label="Main"></nav>
        <div class="shell-user"></div>
      </div>`);
    this.renderNav();
    this.renderUser();
    this.#disposers.push(
      this.#nav.subscribe(() => this.renderNav()),
      this.#session.watch(['user', 'ready'], () => this.renderUser()),
      on(this.#host, 'click', '[data-shell-action]', (event, target) => this.#onAction(event, target)),
      on(this.#host, 'click', '.shell-menu a', () => this.#toggleMenu(false)),
    );
    const outside = (event) => { if (this.#menuOpen && !$('.shell-user', this.#host)?.contains(event.target)) this.#toggleMenu(false); };
    const escape = (event) => { if (event.key === 'Escape' && this.#menuOpen) this.#toggleMenu(false, true); };
    document.addEventListener('click', outside);
    document.addEventListener('keydown', escape);
    this.#disposers.push(() => document.removeEventListener('click', outside),
      () => document.removeEventListener('keydown', escape));
  }

  /** Re-render the account slot (e.g. once every feature has started). */
  refresh() {
    this.renderUser();
  }

  /** Mark the entry the current path belongs to. */
  setActive(path) {
    this.#path = path;
    const active = activeNavId(this.#nav.items, path);
    for (const link of this.#host.querySelectorAll('.shell-nav-link')) {
      const current = link.dataset.navId === active;
      link.classList.toggle('is-active', current);
      if (current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  renderNav() {
    const host = $('.shell-nav', this.#host);
    if (!host) return;
    render(host, this.#nav.items.map((item) => html`
      <a class="shell-nav-link" href="${item.href}" data-nav-id="${item.id}">
        ${item.icon ? raw(html`<img class="shell-nav-icon" src="/assets/icons/${item.icon}" alt=""/>`) : ''}
        <span>${item.label}</span>
      </a>`).join(''));
    this.setActive(this.#path);
  }

  renderUser() {
    const host = $('.shell-user', this.#host);
    if (!host) return;
    this.#menuOpen = false;
    const { user, ready } = this.#session.state;
    if (!this.#authEnabled()) {
      render(host, '');
    } else if (!ready) {
      render(host, html`<span class="shell-user-pending" aria-hidden="true"></span>`);
    } else if (!user) {
      render(host, html`<button class="btn btn-sm btn-primary shell-signin" type="button" data-shell-action="signin">Sign in</button>`);
    } else {
      render(host, this.#userMenu(user));
      guardAvatarImages(host);
    }
  }

  #userMenu(user) {
    const name = user.name || user.email?.split('@')[0] || 'Account';
    return html`
      <button class="shell-account" type="button" data-shell-action="menu" aria-haspopup="menu"
              aria-expanded="false" aria-label="Account menu" title="${user.email || name}">
        ${raw(avatarMarkup(user))}
      </button>
      <div class="shell-menu" role="menu" hidden>
        <div class="shell-menu-heading">Signed in as</div>
        <strong class="shell-menu-name">${name}</strong>
        <span class="shell-menu-email">${user.email || ''}</span>
        <a class="shell-menu-item" role="menuitem" href="/account">Account</a>
        <button class="shell-menu-item shell-menu-signout" role="menuitem" type="button" data-shell-action="signout">Sign out</button>
      </div>`;
  }

  /** data-shell-action -> handler (a new header action is one entry). */
  #actions = {
    menu: (event) => {
      event.stopPropagation();
      this.#toggleMenu(!this.#menuOpen);
    },
    signin: () => this.#events.emit(APP_EVENTS.AUTH_REQUIRED, { reason: 'signin' }),
    signout: () => {
      this.#toggleMenu(false);
      this.#events.emit(APP_EVENTS.AUTH_SIGNOUT, {});
    },
  };

  #onAction(event, target) {
    const action = target.dataset.shellAction;
    if (Object.hasOwn(this.#actions, action)) this.#actions[action](event);
  }

  #toggleMenu(open, restoreFocus = false) {
    const menu = $('.shell-menu', this.#host);
    const button = $('.shell-account', this.#host);
    if (!menu || !button) return;
    this.#menuOpen = open;
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector('.shell-menu-item')?.focus();
    else if (restoreFocus) button.focus();
  }

  /** Remove every listener (the header normally lives for the whole session). */
  destroy() {
    this.#disposers.splice(0).forEach((dispose) => dispose());
  }
}
