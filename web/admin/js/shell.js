/**
 * The signed-in console: sidebar, top bar, the current section and the
 * record drawer.
 *
 * A section module exports {id, title, live, create(ctx)}; create() returns
 * {refresh({first, reset}), destroy?()}. The shell owns the polling timer:
 * live sections refresh every 5 s while "Live" is on and the tab is visible;
 * switching sections aborts in-flight requests, runs cleanups and clears the
 * timer.
 */
import { $, on } from '../../js/core/dom.js';
import { toastError } from '../../js/ui/toast.js';
import { humanize } from './format.js';
import { parsePath, pathFor, SECTIONS, sectionOfKind } from './routes.js';
import { errorPanel, h, loading, mount } from './ui.js';

export const LIVE_INTERVAL_MS = 5000;

/**
 * @typedef {object} ViewContext
 * @property {import('./api.js').AdminApi} api
 * @property {HTMLElement} host           the section's container
 * @property {{email: string, role: string, canOperate: boolean}} admin
 * @property {AbortSignal} signal         aborted when the section is left
 * @property {(kind: string, id: string) => void} open   open a record drawer
 * @property {(fn: () => void) => void} onCleanup
 * @property {() => void} refresh         reload the section now
 */

export class Shell {
  #api;
  #views;
  #details;
  #admin;
  #drawer;
  #current = null; // {view, instance, controller, cleanups}
  #timer = null;
  #busy = false;
  #unbind = [];

  /**
   * @param {object} deps
   * @param {import('./api.js').AdminApi} deps.api
   * @param {Object<string, object>} deps.views    section id -> section module
   * @param {Object<string, Function>} deps.details record kind -> opener(ctx, id)
   * @param {{email: string, role: string, canOperate: boolean}} deps.admin
   * @param {import('./drawer.js').Drawer} deps.drawer
   * @param {() => void} deps.onSignOut
   */
  constructor({ api, views, details, admin, drawer, onSignOut }) {
    this.#api = api;
    this.#views = views;
    this.#details = details;
    this.#admin = admin;
    this.#drawer = drawer;
    this.#renderChrome();
    const nav = $('#nav');
    this.#unbind.push(
      on(nav, 'click', 'a[data-section]', (event, link) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
        event.preventDefault();
        this.navigate(link.dataset.section);
      }),
      on(document, 'click', '[data-open]', (event, link) => {
        event.preventDefault();
        const at = link.dataset.open.indexOf(':');
        this.open(link.dataset.open.slice(0, at), link.dataset.open.slice(at + 1));
      }),
      on(document, 'keydown', 'tr[data-open]', (event, row) => {
        if (event.key === 'Enter') row.click();
      }),
      on(document, 'click', 'a[data-goto]', (event, link) => {
        event.preventDefault();
        this.navigate(link.dataset.goto);
      }),
      on($('#console'), 'click', '[data-shell=refresh]', () => this.refresh({ reset: true })),
      on($('#console'), 'change', '[data-shell=auto]', () => this.#schedule()),
      on($('#console'), 'click', '[data-shell=signout]', () => onSignOut()),
    );
    const onPop = () => this.route();
    const onVisible = () => {
      if (!document.hidden && this.#current?.view.live) this.refresh();
    };
    window.addEventListener('popstate', onPop);
    document.addEventListener('visibilitychange', onVisible);
    this.#unbind.push(() => window.removeEventListener('popstate', onPop),
      () => document.removeEventListener('visibilitychange', onVisible));
  }

  /** Show the section the URL points at (and its record, if any). */
  route() {
    const { section, record } = parsePath(location.pathname);
    if (this.#current?.view.id !== section) this.#mount(section);
    if (record) this.open(record.kind, record.id, { push: false });
    else this.#drawer.close();
  }

  /** Go to a section (adds a history entry). */
  navigate(section) {
    const path = pathFor(section);
    if (location.pathname !== path) history.pushState(null, '', path);
    this.route();
  }

  /**
   * Open a record in the drawer; when it belongs to the current section the
   * URL is updated so the record can be shared or reloaded.
   */
  open(kind, id, { push = true } = {}) {
    const opener = this.#details[kind];
    if (!opener || !id) return;
    const section = sectionOfKind(kind);
    if (push && section === this.#current?.view.id) {
      const path = pathFor(section, id);
      if (location.pathname !== path) history.pushState(null, '', path);
    }
    opener({
      api: this.#api, drawer: this.#drawer, admin: this.#admin,
      open: (k, i) => this.open(k, i),
      changed: () => this.refresh(),
    }, id);
  }

  /**
   * Reload the current section.
   * @param {{reset?: boolean}} [options] reset: also reload extended lists
   */
  async refresh({ reset = false, first = false } = {}) {
    const current = this.#current;
    if (!current) return;
    if (this.#busy && !first && !reset) return; // the running refresh reschedules when it ends
    clearTimeout(this.#timer);
    this.#busy = true;
    try {
      await current.instance.refresh({ first, reset });
      if (current === this.#current) $('#stamp').textContent = `Updated ${new Date().toLocaleTimeString()}`;
    } catch (error) {
      if (error?.name === 'AbortError' || current !== this.#current) return;
      if (first) mount(current.host, errorPanel(error));
      else if (error?.status !== 401) toastError(error);
    } finally {
      if (current === this.#current) {
        this.#busy = false;
        this.#schedule();
      }
    }
  }

  /** Tear everything down (sign-out). */
  destroy() {
    this.#leave();
    this.#drawer.close();
    this.#unbind.splice(0).forEach((fn) => fn());
  }

  #mount(section) {
    this.#leave();
    const view = this.#views[section] ?? this.#views.overview;
    const host = $('#view');
    const controller = new AbortController();
    const cleanups = [];
    $('#title').textContent = view.title;
    document.title = `${view.title} \u00b7 CodeLeaf Admin`;
    document.querySelectorAll('#nav a[data-section]').forEach((a) => {
      const active = a.dataset.section === view.id;
      a.classList.toggle('active', active);
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    $('#live-toggle').hidden = !view.live;
    mount(host, loading());
    const ctx = {
      api: this.#api, host, admin: this.#admin, signal: controller.signal,
      open: (kind, id) => this.open(kind, id),
      onCleanup: (fn) => cleanups.push(fn),
      refresh: () => this.refresh({ reset: true }),
    };
    this.#current = { view, host, controller, cleanups, instance: view.create(ctx) };
    this.#busy = false;
    this.refresh({ first: true, reset: true });
  }

  #leave() {
    clearTimeout(this.#timer);
    this.#timer = null;
    const current = this.#current;
    this.#current = null;
    if (!current) return;
    current.controller.abort();
    try { current.instance.destroy?.(); } catch (error) { console.error(error); }
    current.cleanups.splice(0).forEach((fn) => {
      try { fn(); } catch (error) { console.error(error); }
    });
  }

  #schedule() {
    clearTimeout(this.#timer);
    this.#timer = null;
    const view = this.#current?.view;
    if (!view?.live || !$('#auto').checked || document.hidden) return;
    this.#timer = setTimeout(() => this.refresh(), LIVE_INTERVAL_MS);
  }

  #renderChrome() {
    mount($('#nav'), SECTIONS.filter(([id]) => this.#views[id]).map(([id, label]) =>
      h`<a href="${pathFor(id)}" data-section="${id}">${label}</a>`));
    mount($('#who'), h`<div class="who-email">${this.#admin.email}</div>
      <div class="muted">${humanize(this.#admin.role)}${this.#admin.canOperate ? '' : ' \u00b7 read-only'}</div>`);
  }
}
