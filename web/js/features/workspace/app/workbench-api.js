/**
 * WorkbenchApi: what contributions (sections, tools, runner views) may do
 * with the IDE. A narrow facade over the controller and the editor, so
 * contributions never reach into workspace internals.
 */

/** @typedef {import('../../../contracts/workspace.js').WorkbenchApi} WorkbenchApi */

/**
 * @param {object} deps
 * @param {import('./controller.js').WorkspaceController} deps.controller
 * @param {() => object|null} deps.editor        the mounted EditorArea, or null
 * @param {() => void} deps.run
 * @param {(panel: string) => void} deps.showPanel
 * @param {(id?: string) => void} [deps.closeTool]
 * @param {import('../../../core/events.js').EventBus} deps.accountEvents   emits "account" after a reload
 * @returns {WorkbenchApi}
 */
export function createWorkbenchApi({ controller, editor, run, showPanel, closeTool = () => {}, accountEvents }) {
  const relay = {
    active: (handler) => controller.events.on('active:changed', ({ path }) => handler(controller.file(path))),
    'file:changed': (handler) => controller.events.on('file:changed', handler),
    'file:renamed': (handler) => controller.events.on('file:renamed', handler),
    'file:deleted': (handler) => controller.events.on('file:deleted', handler),
    account: (handler) => accountEvents.on('account', handler),
  };

  return Object.freeze({
    accountId: () => controller.accountId,
    activeFile: () => controller.activeFile(),
    readFile: (path) => controller.file(path),
    listFiles: () => controller.tree.files().map((entry) => ({ path: entry.path, name: entry.path.split('/').pop() })),
    openFile: (path) => controller.open(path),
    createFile: (name, content) => controller.createUniqueFile(name, content),
    writeFile: (path, content) => {
      const changed = controller.updateContent(path, content, 'api');
      if (changed) editor()?.syncDoc(path, String(content));
      return changed;
    },
    insertText: (text) => editor()?.insertText(String(text ?? '')),
    replaceContent: (text) => editor()?.replaceContent(String(text ?? '')) ?? false,
    undo: () => editor()?.undo() ?? false,
    revealLine: (line) => editor()?.revealLine(line),
    markLines: (owner, markers) => editor()?.markLines(owner, markers ?? []),
    openPreview: (preview) => controller.openPreview(preview),
    storage: (namespace) => controller.store.scoped(namespace),
    on: (event, handler) => {
      const subscribe = relay[event];
      if (!subscribe) throw new Error(`Unknown workbench event "${event}"`);
      return subscribe(handler);
    },
    run: () => run(),
    showPanel: (panel) => showPanel(panel),
    closeTool: (id) => closeTool(id),
  });
}
