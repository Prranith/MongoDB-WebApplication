/**
 * WorkspacePage: composes the IDE views for one mount and keeps them in step
 * with the controller. State lives in the WorkspaceController, which
 * outlives the page; layout is PageLayout's, command actions PageActions'.
 */
import { render } from '../../../core/dom.js';
import { toast } from '../../../ui/toast.js';
import { buildCommands, shortcutMap } from '../app/commands.js';
import { kindLabel } from '../domain/file-kinds.js';
import { languageLabel } from '../domain/languages.js';
import { closeContextMenu } from './context-menu.js';
import { createFileActions } from './file-actions.js';
import { layoutMarkup, regionsOf } from './layout.js';
import { PageActions } from './page-actions.js';
import { bindEditorDrop, bindPageHide, bindShortcuts, storageLabel, warnStorageFailed } from './page-input.js';
import { PageLayout } from './page-layout.js';
import { createPageParts } from './page-parts.js';

const EMPTY_COPY = {
  browser: 'Pick a file in the Explorer, or create one. Files are saved in this browser.',
  local: 'Pick a file in the Explorer, or create one. Changes are saved to the folder on your disk.',
  snapshot: 'Pick a file in the Explorer. This copy of the folder is read-only.',
};

export class WorkspacePage {
  #ctx;
  #deps;
  #root = null;
  #parts = {};
  #layout = null;
  #actions = null;
  #off = [];
  #commands = [];
  #shortcuts = new Map();

  /**
   * @param {import('../../../core/context.js').AppContext} ctx
   * @param {{controller: object, registry: object, workbench: object, runs: object, session: object, sources: object,
   *          panelPath: (panel: string) => string, takePendingTour?: () => boolean}} deps
   */
  constructor(ctx, deps) {
    this.#ctx = ctx;
    this.#deps = deps;
  }

  get editorArea() { return this.#parts.editor ?? null; }
  isMounted() { return Boolean(this.#root?.isConnected); }

  /** Parts the RunController needs while this page is mounted. */
  runParts() {
    const { console: panel, editor, status } = this.#parts;
    if (!panel) return null;
    return { console: { begin: (o) => { this.#layout.setConsoleOpen(true); return panel.begin(o); }, status: (t, k) => panel.status(t, k) },
      editor, status };
  }

  mount(host, panel) {
    const { controller, registry, workbench, session, sources } = this.#deps;
    render(host, layoutMarkup());
    this.#root = host.firstElementChild;
    const regions = regionsOf(this.#root);
    const files = createFileActions(controller, sources);
    const parts = this.#parts = createPageParts(this.#root, regions, { controller, registry, workbench, files },
      this.#partHooks(files));
    this.#layout = new PageLayout(this.#root, { controller, registry, parts, onConsoleChange: () => this.#updateRunUi(),
      can: { run: () => this.#actions.canRun(), panel: (p) => this.#actions.hasPanel(p), feature: (f) => this.#actions.hasFeature(f) } });
    this.#actions = new PageActions({ ctx: this.#ctx, deps: this.#deps, parts, layout: this.#layout, files,
      commands: () => this.#commands, requestPanel: (p) => this.requestPanel(p) });

    this.#layout.apply();
    this.#rebuildCommands();
    this.#bindState();
    this.#off.push(
      ...bindEditorDrop(regions.editor, files),
      ...this.#layout.bindResizers(),
      ...bindShortcuts({ shortcuts: () => this.#shortcuts, zoomKey: (event) => this.#parts.console.handleZoomKey(event) }),
    );
    session.setLive(() => this.#parts.editor?.snapshot() ?? null);
    this.#off.push(parts.editor.onActivity(() => {
      this.#parts.status.setCursor(this.#parts.editor.editor.cm.getCursor());
      session.notify();
    }));

    this.showPanel(panel);
    this.#onActiveChanged();
    this.#sourceChanged();
    parts.tabs.render();
    const store = controller.store;
    if ((this.#deps.takePendingTour?.() && !store.tourDone) || store.firstVisit) this.openTour();
    return () => this.destroy();
  }

  /** Apply a panel chosen by the route. */
  showPanel(panel) {
    this.#deps.controller.setLayout({ panel, sidebarOpen: true });
    this.#layout.applySidebar();
    this.#parts.panels.show(panel);
    this.#layout.renderActivity();
  }

  /** Ask the router for a panel's URL (so back/forward work). */
  requestPanel(panel) { this.#ctx.router.navigate(this.#deps.panelPath(panel)); }

  openTour() { this.#actions.openTour(); }
  closeTool(id) { this.#layout?.closeTool(id); }

  destroy() {
    this.#deps.controller.flush();
    this.#deps.session.setLive(null);
    this.#actions?.closeTour();
    closeContextMenu();
    this.#off.forEach((off) => off());
    this.#off = [];
    Object.values(this.#parts).forEach((part) => part?.destroy?.());
    this.#parts = {};
    this.#root = null;
  }

  /** Account switched: forget open documents and redraw everything. */
  accountChanged() {
    this.#parts.editor.reset();
    this.#parts.panels.filesChanged();
    this.#parts.panels.historyChanged();
    this.#parts.tabs.render();
    this.#layout.apply();
    this.#sourceChanged();
    this.#onActiveChanged();
  }

  // ── Internals ──────────────────────────────────────────────────────────
  /** The callbacks the parts get (they never see the page itself). */
  #partHooks(files) {
    const { controller } = this.#deps;
    const editorActions = { import: () => files.importFiles(), 'open-folder': () => files.openFolder() };
    return {
      commands: () => this.#commands,
      onMenuAction: (command) => (command === 'run.toggle' ? this.#deps.runs.toggle() : this.#actions.toggleConsole()),
      onPanel: (p) => this.#onActivity(p),
      onSettings: () => this.#actions.openSettings(),
      toggleTool: (id) => this.#layout.toggleTool(id),
      onEditorAction: (action) => (Object.hasOwn(editorActions, action) ? editorActions[action]() : this.#actions.newFile()),
      closeConsole: () => this.#layout.setConsoleOpen(false),
      onPalette: () => this.#actions.openPalette(),
      onLanguage: () => this.#describeLanguage(),
      reveal: (path, line, column) => { controller.open(path); if (line) this.#parts.editor.revealLine(line, column); },
    };
  }

  #rebuildCommands() {
    this.#commands = buildCommands(this.#actions);
    this.#shortcuts = shortcutMap(this.#commands);
  }

  #bindState() {
    const { controller, registry } = this.#deps;
    const ui = controller.ui;
    this.#off.push(
      ui.watch(['tabs', 'active', 'dirty'], () => this.#parts.tabs.render()),
      ui.watch(['tree', 'active', 'dirty', 'source', 'reconnect'], () => this.#parts.panels.filesChanged()),
      ui.watch('history', () => this.#parts.panels.historyChanged()),
      ui.watch('running', () => this.#updateRunUi()),
      ui.watch('settings', (state) => this.#parts.editor.applySettings(state.settings)),
      controller.events.on('source:changed', () => { this.#parts.editor.reset(); this.#sourceChanged(); }),
      controller.events.on('active:changed', () => this.#onActiveChanged()),
      controller.events.on('file:renamed', ({ from, to }) => this.#parts.editor.renameDoc(from, to)),
      controller.events.on('file:deleted', ({ path }) => this.#parts.editor.dropDoc(path)),
      controller.events.on('storage:failed', (detail) => warnStorageFailed(detail)),
      controller.events.on('workbench:replace', ({ path, content }) => {
        if (controller.ui.get('active') === path) this.#parts.editor.replaceContent(content);
      }),
      registry.onChange(() => {
        this.#rebuildCommands();
        this.#parts.panels.sectionsChanged();
        this.#parts.tools.prune(registry.tools());
        this.#layout.renderActivity();
        this.#layout.applyTool();
        this.#parts.editor.refreshActive();
      }),
    );
    this.#off.push(...bindPageHide(() => controller.flush()));
  }

  #onActiveChanged() {
    const { controller, registry, session } = this.#deps;
    const file = controller.activeFile();
    const runner = file && !file.readOnly ? registry.runnerFor(file.path) : null;
    this.#parts.editor.show(file?.path ?? null);
    this.#parts.console.configure({ stdin: Boolean(runner?.stdin), stdinText: file ? controller.stdinFor(file.path) : '' });
    const language = file?.binary ? { label: kindLabel(file.path) } : runner?.describe?.(file) ?? { label: languageLabel(file?.language) };
    this.#parts.status.setLanguage(file ? language : null);
    this.#parts.status.setCursor(file && !file.binary ? this.#parts.editor.editor.cm.getCursor() : null);
    this.#layout.applyConsole();
    this.#updateRunUi();
    session.notify();
  }

  #sourceChanged() {
    const { kind, label } = this.#deps.controller.ui.get('source');
    this.#parts.editor.setEmptyCopy(EMPTY_COPY[kind] ?? EMPTY_COPY.browser);
    this.#parts.status.setStorage(storageLabel(kind, label, this.#ctx.session.get('user')));
  }

  #updateRunUi() {
    this.#parts.menubar.update({ runnable: this.#actions.canRun(), running: this.#actions.isRunning(),
      consoleOpen: this.#deps.controller.ui.get('layout').consoleOpen });
  }

  #onActivity(panel) {
    if (panel === this.#parts.panels.active) this.#layout.toggleSidebar();
    else this.requestPanel(panel);
  }

  #describeLanguage() {
    const file = this.#actions.activeFile();
    if (!file) return;
    if (file.binary) { toast(`${kindLabel(file.path)}: shown as a preview; it cannot be edited as text.`); return; }
    const runner = this.#deps.registry.runnerFor(file.path);
    const info = runner?.describe?.(file);
    toast(info?.detail ?? (runner ? `${runner.label}: press Ctrl+Enter to run.` : `${languageLabel(file.language)}: this file type opens as a plain editor.`));
  }
}
