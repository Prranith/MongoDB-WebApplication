/**
 * Browser composition root: asks the server which services are running,
 * builds the shared context, and boots the features that can work with them.
 *
 * The context is the only way features reach shared facilities (dependency
 * injection); no feature reads globals or imports another feature. Features
 * get read-only views (ctx.services, ctx.features); the registry and the raw
 * HttpClient stay private to this module.
 */
import { createApi } from './api/index.js';
import { APP_EVENTS } from './contracts/events.js';
import { EventBus } from './core/events.js';
import { Extensions } from './core/extensions.js';
import { FeatureRegistry } from './core/features.js';
import { HttpClient } from './core/http.js';
import { Router } from './core/router.js';
import { ServiceCatalog } from './core/services.js';
import { Store } from './core/store.js';
import { ViewHost } from './core/view.js';
import { FEATURES } from './features/index.js';
import { browserUi } from './ui/browser-ui.js';
import { installRateLimitNotice } from './ui/rate-limit-notice.js';

/** Paths the server renders itself (pages, API, static assets): links to them are not intercepted. */
const SERVER_PATHS = /^\/(api|assets)\/|^\/(about|faq|privacy|terms|contact|guides\/.*|admin(\/.*)?|robots\.txt|sitemap\.xml)$/;

async function runningServices(api) {
  try {
    return (await api.platform.health()).services ?? [];
  } catch (error) {
    console.error('[boot] health check failed; starting with offline features only', error);
    return [];
  }
}

/** Read-only view of the registry for features (they only ask, never register or boot). */
const featureCatalog = (registry) => Object.freeze({
  isEnabled: (name) => registry.isEnabled(name),
  get enabled() { return registry.enabled; },
});

async function boot() {
  const events = new EventBus();
  const http = new HttpClient({ events });
  const api = createApi(http);
  installRateLimitNotice(events);

  const services = await runningServices(api);
  const registry = new FeatureRegistry();

  /** @type {import('./core/context.js').AppContext} */
  const ctx = {
    events,
    api,
    ui: browserUi,
    router: new Router({ events, isExternalPath: (path) => SERVER_PATHS.test(path) }),
    view: new ViewHost(document.getElementById('app-main'), { events }),
    dock: document.getElementById('app-dock'),
    session: new Store({ user: null, ready: false }),
    extensions: new Extensions(),
    services: new ServiceCatalog(services),
    features: featureCatalog(registry),
  };

  registry.register(...FEATURES);
  await registry.boot(ctx, services);
  events.emit(APP_EVENTS.APP_READY, { services, features: registry.enabled });
  await ctx.router.start();
}

boot();
