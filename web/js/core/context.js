/**
 * Type documentation for the context every feature receives in setup(ctx).
 * (JSDoc only; nothing here runs.)
 *
 * @typedef {object} AppContext
 * @property {import('./events.js').EventBus} events      cross-feature pub/sub (names: ../contracts/events.js)
 * @property {ReturnType<import('../api/index.js').createApi>} api  one client per backend service
 * @property {import('../contracts/ui.js').UiPort} ui     toasts, dialogs, progress bars (inject into presenters)
 * @property {import('./router.js').Router} router        register routes, navigate
 * @property {import('./view.js').ViewHost} view          mount the current page into #app-main
 * @property {HTMLElement} dock                           #app-dock: persistent layer (meeting dock, tours)
 * @property {import('./store.js').Store} session         { user, ready } — signed-in user
 * @property {import('./extensions.js').Extensions} extensions  extension points between features
 * @property {import('./services.js').ServiceCatalog} services  backend services that are running
 * @property {FeatureCatalog} features                    which features are enabled (read-only)
 *
 * @typedef {object} FeatureCatalog
 * @property {(name: string) => boolean} isEnabled
 * @property {string[]} enabled
 *
 * Shared events: names and payload typedefs live in ../contracts/events.js
 * (APP_EVENTS: auth:changed, auth:required, auth:signout, auth:account-created,
 * http:unauthorized, http:rate-limited, route:changed, view:mounted,
 * app:ready, analytics:summary).
 *
 * Extension points (ctx.extensions): names and contracts live in
 * ../contracts/ (extensions.js, workspace.js). A consumer must work when the
 * provider is absent: `ctx.extensions.get(key)` returns null, and the
 * consumer hides that UI.
 *
 * Aliases kept for features that reference these types through this module:
 * @typedef {import('../contracts/extensions.js').NavItem} NavItem
 * @typedef {import('../contracts/extensions.js').WorkspaceSnapshot} WorkspaceSnapshot
 * @typedef {import('../contracts/extensions.js').WorkspaceSession} WorkspaceSession
 */
export {};
