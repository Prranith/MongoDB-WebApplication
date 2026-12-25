/**
 * Shell feature: the global header (brand, navigation, account slot), the
 * home page, the not-found page and the cookie notice.
 *
 * Provides the "shell.nav" extension point; other features add their entries
 * (Workspace 10, Exams 20, Meetings 30) and the header re-renders.
 */
import { EXTENSION_POINTS } from '../../contracts/extensions.js';
import { defineFeature } from '../../core/features.js';
import { NavRegistry } from './model/nav-registry.js';
import { showCookieConsent } from './views/cookie-consent.js';
import { ShellHeader } from './views/header.js';
import { mountHome } from './views/home.js';
import { renderNotFound } from './views/not-found.js';
import { APP_EVENTS } from '../../contracts/events.js';

export default defineFeature({
  name: 'shell',
  requires: [],
  styles: [new URL('./shell.css', import.meta.url).pathname],

  setup(ctx) {
    const nav = new NavRegistry();
    ctx.extensions.provide(EXTENSION_POINTS.SHELL_NAV, nav);

    const header = new ShellHeader(document.getElementById('app-header'), {
      nav,
      session: ctx.session,
      events: ctx.events,
      authEnabled: () => ctx.features.isEnabled('auth'),
    });
    header.mount();

    // Counters arrive once from the analytics feature (if it runs); keep the
    // latest so the home page can show them whenever it is mounted.
    let summary = null;
    ctx.events.on(APP_EVENTS.ANALYTICS_SUMMARY, (payload) => { summary = payload ?? null; });

    ctx.router.add('/', () => ctx.view.mount((host) => mountHome(host, {
      isEnabled: (name) => ctx.features.isEnabled(name),
      events: ctx.events,
      latestSummary: () => summary,
    }), { layout: 'app', name: 'home' }));

    ctx.router.fallback(({ path }) => {
      header.setActive(path);
      return ctx.view.mount((host) => renderNotFound(host, path), { layout: 'app', name: 'not-found' });
    });

    ctx.events.on(APP_EVENTS.ROUTE_CHANGED, ({ path }) => header.setActive(path));
    ctx.events.once(APP_EVENTS.APP_READY, () => {
      header.refresh();
      showCookieConsent(ctx.dock);
    });
  },
});
