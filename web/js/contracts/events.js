/**
 * Names of the application events carried on the shared EventBus (ctx.events).
 *
 * Pattern: Observer (publish/subscribe) with a typed topic registry, so a
 * typo in an event name is a missing property instead of a silent no-op.
 * Features import the name from here instead of repeating string literals;
 * the string values never change, so existing listeners keep working.
 */

export const APP_EVENTS = Object.freeze({
  AUTH_CHANGED: 'auth:changed',
  AUTH_REQUIRED: 'auth:required',
  AUTH_SIGNOUT: 'auth:signout',
  AUTH_ACCOUNT_CREATED: 'auth:account-created',
  HTTP_UNAUTHORIZED: 'http:unauthorized',
  HTTP_RATE_LIMITED: 'http:rate-limited',
  ROUTE_CHANGED: 'route:changed',
  VIEW_MOUNTED: 'view:mounted',
  APP_READY: 'app:ready',
  ANALYTICS_SUMMARY: 'analytics:summary',
});

/**
 * Payloads, by event:
 *
 * @typedef {{ user: object|null }} AuthChangedEvent
 *          "auth:changed": sign in/out (the session store also updates).
 * @typedef {{ reason?: string, then?: () => void }} AuthRequiredEvent
 *          "auth:required": ask the auth feature to open sign-in; `then` runs after
 *          success. `reason` is a short sentence shown in the dialog ("Sign in to run code.").
 * @typedef {{}} AuthSignoutEvent
 *          "auth:signout": ask the auth feature to sign out (e.g. from the header menu).
 * @typedef {{ user: object }} AuthAccountCreatedEvent
 *          "auth:account-created": a new account was just verified (e.g. start the workspace tour).
 * @typedef {import('../core/http.js').ApiError} HttpErrorEvent
 *          "http:unauthorized" (any 401) and "http:rate-limited" (any 429).
 * @typedef {{ path: string, params: Record<string, string>, query: Record<string, string> }} RouteChangedEvent
 *          "route:changed": emitted once per completed navigation (stale ones are dropped).
 * @typedef {{ name: string, layout: string }} ViewMountedEvent
 *          "view:mounted": emitted once per current view (stale mounts are dropped).
 * @typedef {{ services: string[], features: string[] }} AppReadyEvent
 *          "app:ready": every enabled feature finished setup.
 * @typedef {object} AnalyticsSummaryEvent
 *          "analytics:summary": visitor counters (the home page shows them).
 */
