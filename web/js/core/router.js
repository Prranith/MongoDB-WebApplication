/**
 * History-API router. Features register their own routes, so adding or
 * removing a feature adds or removes its URLs without touching this file.
 *
 *   router.add('/exams/:examId', ({ params, query }) => view.show(params.examId));
 *
 * Route handlers may return a cleanup function, called when the user leaves.
 *
 *   router.redirect('/dbexplorer', '/workspace/databases');   // keep old links working
 *
 * Which paths belong to the server (rendered pages, /api, /assets) is a policy
 * the composition root injects as `isExternalPath`; links to them, or marked
 * with data-external, are left to the browser.
 *
 * Pattern: Front Controller with a route table; the external-path rule is an
 * injected Strategy (Open/Closed). Each navigation takes a token, so a slow
 * handler that finishes after a newer navigation is discarded (its cleanup runs).
 */
import { APP_EVENTS } from '../contracts/events.js';

/** decodeURIComponent that keeps a malformed segment (e.g. "%E0") as typed. */
export const safeDecode = (segment) => {
  try { return decodeURIComponent(segment); } catch { return segment; }
};

const runCleanup = (cleanup) => {
  if (typeof cleanup !== 'function') return;
  try { cleanup(); } catch (error) { console.error('[router] cleanup failed', error); }
};

export class Router {
  #routes = [];
  #notFound = () => {};
  #cleanup = null;
  #events;
  #isExternalPath;
  #navigation = 0;

  /** @param {{events?: object, isExternalPath?: (pathname: string) => boolean}} [options] */
  constructor({ events, isExternalPath = () => false } = {}) {
    this.#events = events;
    this.#isExternalPath = isExternalPath;
  }

  add(pattern, handler, { title } = {}) {
    const keys = [];
    const source = pattern
      .replace(/\/+$/, '')
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/:(\w+)/g, (_, key) => {
        keys.push(key);
        return '([^/]+)';
      });
    this.#routes.push({ pattern, regex: new RegExp(`^${source || ''}/?$`), keys, handler, title });
    return this;
  }

  /** Send an old path to its new home, keeping the query string. */
  redirect(from, to) {
    return this.add(from, ({ params }) => {
      const target = to.replace(/:(\w+)/g, (_, key) => encodeURIComponent(params[key] ?? ''));
      queueMicrotask(() => this.navigate(target + location.search, { replace: true }));
    });
  }

  fallback(handler) {
    this.#notFound = handler;
    return this;
  }

  start() {
    window.addEventListener('popstate', () => this.#resolve());
    document.addEventListener('click', (event) => this.#interceptLink(event));
    return this.#resolve();
  }

  navigate(path, { replace = false, state = {} } = {}) {
    if (path === location.pathname + location.search) return this.#resolve();
    history[replace ? 'replaceState' : 'pushState'](state, '', path);
    return this.#resolve();
  }

  get current() {
    return location.pathname;
  }

  async #resolve() {
    const path = location.pathname.replace(/\/+$/, '') || '/';
    const query = Object.fromEntries(new URLSearchParams(location.search));
    runCleanup(this.#cleanup);
    this.#cleanup = null;
    const token = ++this.#navigation;
    const route = this.#routes.find((candidate) => candidate.regex.test(path));
    if (!route) {
      this.#settle(token, await this.#notFound({ path, query }));
      return;
    }
    const match = route.regex.exec(path);
    const params = Object.fromEntries(route.keys.map((key, i) => [key, safeDecode(match[i + 1])]));
    if (route.title) document.title = `${route.title} · CodeLeaf`;
    const cleanup = await route.handler({ params, query, path });
    if (this.#settle(token, cleanup)) this.#events?.emit(APP_EVENTS.ROUTE_CHANGED, { path, params, query });
  }

  /** Keep a handler's cleanup if its navigation is still current; otherwise run it now. */
  #settle(token, cleanup) {
    if (token !== this.#navigation) {
      runCleanup(cleanup);
      return false;
    }
    this.#cleanup = cleanup;
    return true;
  }

  #interceptLink(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const anchor = event.target.closest?.('a[href]');
    if (!anchor || anchor.target || anchor.hasAttribute('download') || anchor.dataset.external !== undefined) return;
    const url = new URL(anchor.href, location.href);
    if (url.origin !== location.origin || this.#isExternalPath(url.pathname)) return;
    event.preventDefault();
    this.navigate(url.pathname + url.search);
  }
}
