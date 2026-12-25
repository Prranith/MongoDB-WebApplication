/**
 * Composition Root helpers of the workspace feature: small named factories
 * that build the object graph and bind it to the app (accounts, session
 * extension, walkthrough, routes). index.js calls them in order, so wiring
 * stays readable and every piece is chosen in one place.
 */
import { EventBus } from '../../core/events.js';
import { WorkspaceController } from './app/controller.js';
import { RunController } from './app/run-controller.js';
import { SourceManager } from './app/sources.js';
import { createWorkbenchApi } from './app/workbench-api.js';
import { RunnerRegistry } from './domain/runner-registry.js';
import { SessionHub } from './domain/session-hub.js';
import { FolderAccess } from './services/folder-access.js';
import { BrowserFileSource } from './services/sources/browser-source.js';
import { accountIdOf, WorkspaceStore } from './services/workspace-store.js';
import { WorkspacePage } from './views/page.js';
import { APP_EVENTS } from '../../contracts/events.js';
import { EXTENSION_POINTS } from '../../contracts/extensions.js';

export const PANEL_PATHS = Object.freeze({ files: '/workspace', databases: '/workspace/databases', history: '/workspace/history',
  guide: '/workspace/guide', search: '/workspace/search' });
const LEGACY_REDIRECTS = { '/workspaceide': '/workspace', '/dbexplorer': '/workspace/databases', '/history': '/workspace/history',
  '/guide': '/workspace/guide', '/search': '/workspace/search' };

export const panelPath = (panel) => PANEL_PATHS[panel] ?? PANEL_PATHS.files;

/** The WorkspacePage currently on screen (at most one), shared by the factories below. */
export class PageSlot {
  /** @type {WorkspacePage|null} */
  page = null;

  /** The page if it is still in the document, else null. */
  mounted() { return this.page?.isMounted() ? this.page : null; }
}

/**
 * @typedef {object} WorkspaceCore
 * @property {RunnerRegistry} registry
 * @property {WorkspaceController} controller
 * @property {SessionHub} session
 * @property {EventBus} accountEvents
 * @property {object} workbench   WorkbenchApi
 * @property {RunController} runs
 * @property {SourceManager} sources
 */

/**
 * The page-independent objects; they outlive every page mount.
 * @param {import('../../core/context.js').AppContext} ctx
 * @param {PageSlot} slot
 * @returns {WorkspaceCore}
 */
export function createWorkspaceCore(ctx, slot) {
  const registry = new RunnerRegistry();
  const controller = new WorkspaceController({ registry });
  const accountEvents = new EventBus();
  let runs = null;
  const workbench = createWorkbenchApi({
    controller,
    editor: () => slot.mounted()?.editorArea ?? null,
    run: () => runs.run(),
    showPanel: (panel) => ctx.router.navigate(panelPath(panel)),
    closeTool: (id) => slot.page?.closeTool(id),
    accountEvents,
  });
  runs = new RunController({ controller, registry, workbench, ui: ctx.ui, view: () => slot.mounted()?.runParts() ?? null });
  registry.setWorkbench(workbench);
  // Files live in a FileSource: the account's browser workspace, or a local folder it opened.
  const sources = new SourceManager({ controller, access: new FolderAccess() });
  return { registry, controller, session: new SessionHub(), accountEvents, workbench, runs, sources };
}

/** Load the current account's workspace, and reload it whenever the signed-in account changes. */
export function bindAccounts(ctx, core, slot) {
  const { controller, sources, runs, session, accountEvents } = core;
  const loadAccount = (accountId) => {
    const browser = new BrowserFileSource(accountId);
    controller.load(new WorkspaceStore(accountId), browser, browser.loadNow());
    sources.start(accountId, browser).catch((error) => console.warn('[workspace] could not restore the folder', error));
  };

  let account = accountIdOf(ctx.session.get('user'));
  loadAccount(account);
  ctx.events.on(APP_EVENTS.AUTH_CHANGED, ({ user } = {}) => {
    const next = accountIdOf(user);
    if (next === account) return;
    account = next;
    runs.stop();
    loadAccount(account);
    accountEvents.emit('account', { accountId: account });
    slot.mounted()?.accountChanged();
    session.notify();
  });
}

/** `workspace.session` keeps answering (from the controller) while the editor is not on screen. */
export function bindSession({ session, controller }, slot) {
  session.setFallback(() => fallbackSnapshot(controller));
  controller.events.on('active:changed', () => { if (!slot.mounted()) session.notify(); });
}

/**
 * The walkthrough opens on the first visit of this browser (page mount) and again once a new
 * account is verified (old app: codeleaf:account-created).
 * @returns {() => boolean} takePendingTour: whether a page mount should open it (and forget the request)
 */
export function bindTour(ctx, { controller }, slot) {
  let tourPending = false;
  ctx.events.on(APP_EVENTS.AUTH_ACCOUNT_CREATED, () => {
    setTimeout(() => { // let the auth:changed re-namespacing land first
      if (controller.store?.tourDone) return;
      const page = slot.mounted();
      if (page) page.openTour();
      else tourPending = true;
    }, 250);
  });
  return () => { const pending = tourPending; tourPending = false; return pending; };
}

/** Offer the extension points and the header link. */
export function provideExtensions(ctx, { registry, session }) {
  ctx.extensions.provide(EXTENSION_POINTS.WORKSPACE_RUNNERS, registry);
  ctx.extensions.provide(EXTENSION_POINTS.WORKSPACE_SESSION, session.api);
  ctx.extensions.get(EXTENSION_POINTS.SHELL_NAV)?.add({ id: 'workspace', label: 'Workspace', href: '/workspace', order: 10 });
}

/**
 * Route handler factory: show a panel on the mounted page, or mount a new page on it.
 * @returns {(panel: string) => () => Promise<undefined>}
 */
export function createPageRoutes(ctx, core, slot, takePendingTour) {
  const { controller, registry, workbench, runs, session, sources } = core;
  return (panel) => async () => {
    const page = slot.mounted();
    if (page) {
      page.showPanel(panel);
      return undefined;
    }
    await ctx.view.mount((host) => {
      const current = new WorkspacePage(ctx, { controller, registry, workbench, runs, session, sources, takePendingTour, panelPath });
      slot.page = current;
      const cleanup = current.mount(host, panel);
      return () => {
        runs.stop();
        cleanup();
        if (slot.page === current) slot.page = null;
      };
    }, { layout: 'workspace', name: 'workspace' });
    return undefined; // the view host tears the page down when another view mounts
  };
}

/** Panel URLs, legacy redirects and the old IDE's info pages (server pages now). */
export function registerRoutes(ctx, show) {
  for (const [panel, path] of Object.entries(PANEL_PATHS)) ctx.router.add(path, show(panel), { title: 'Workspace' });
  for (const [from, to] of Object.entries(LEGACY_REDIRECTS)) ctx.router.redirect(from, to);
  ctx.router.add('/workspaceide/:page', ({ params }) => location.replace(`/${encodeURIComponent(params.page)}`));
  ctx.router.add('/workspaceide/guides/:guide', ({ params }) => location.replace(`/guides/${encodeURIComponent(params.guide)}`));
}

/** Snapshot of the last active file while the editor is not on screen. */
export function fallbackSnapshot(controller) {
  const file = controller.activeFile();
  if (!file) return null;
  return { fileName: file.path, language: file.language, content: file.content, cursor: { line: 0, ch: 0 }, scroll: { top: 0, left: 0 } };
}
