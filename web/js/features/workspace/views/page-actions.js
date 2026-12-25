/**
 * PageActions: what the commands in app/commands.js do on the mounted page
 * (menu bar, command palette and shortcuts all call these).
 */
import { alertDialog } from '../../../ui/dialog.js';
import { toast } from '../../../ui/toast.js';
import { formatSource } from '../domain/format.js';
import { openCommandPalette } from './command-palette.js';
import { openSettingsDialog } from './settings-dialog.js';
import { openWalkthrough } from './walkthrough.js';

export class PageActions {
  #ctx;
  #deps;
  #parts;
  #layout;
  #files;
  #commands;
  #requestPanel;
  #closeTour = null;

  /**
   * @param {object} options
   * @param {import('../../../core/context.js').AppContext} options.ctx
   * @param {object} options.deps            the page's deps (controller, registry, runs...)
   * @param {object} options.parts           the page's view parts
   * @param {import('./page-layout.js').PageLayout} options.layout
   * @param {ReturnType<import('./file-actions.js').createFileActions>} options.files
   * @param {() => object[]} options.commands
   * @param {(panel: string) => void} options.requestPanel
   */
  constructor({ ctx, deps, parts, layout, files, commands, requestPanel }) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#parts = parts;
    this.#layout = layout;
    this.#files = files;
    this.#commands = commands;
    this.#requestPanel = requestPanel;
  }

  activeFile() { return this.#deps.controller.activeFile(); }
  canRun() { const file = this.activeFile(); return Boolean(file && !file.readOnly && this.#deps.registry.runnerFor(file.path)); }
  isRunning() { return this.#deps.runs.running; }
  hasFeature(name) { return this.#ctx.features.isEnabled(name); }
  hasPanel(panel) { return panel !== 'databases' || this.#deps.registry.sections('databases').length > 0; }
  hasFolder() { return this.#deps.controller.source?.kind !== 'browser'; }
  tools() { return this.#deps.registry.tools(); }
  navigate(path) { this.#ctx.router.navigate(path); }
  showPanel(panel) { this.#requestPanel(panel); }
  run() { return this.#deps.runs.run(); }
  stop() { this.#deps.runs.stop(); }
  newFile() { this.#ensureSidebar('files'); this.#parts.panels.explorer.startCreate('file'); }
  newFolder() { this.#ensureSidebar('files'); this.#parts.panels.explorer.startCreate('folder'); }
  /** Menu entry {id, label, run} of a file command (app/file-commands.js). */
  fileCommand(id) { return this.#files.command(id); }
  editorCommand(name) { this.#parts.editor.command(name); }
  clearConsole() { this.#parts.console.clear(); }
  closeActive() { const active = this.#deps.controller.ui.get('active'); if (active) this.#deps.controller.close(active); }
  toggleSidebar() { this.#layout.toggleSidebar(); }
  toggleTool(id) { this.#layout.toggleTool(id); }

  async save() {
    const { controller } = this.#deps;
    const source = controller.source;
    if (source?.writable === false) {
      toast(`"${source.label}" is a read-only copy; nothing is saved.`, { kind: 'warning' });
      return;
    }
    const ok = await controller.saveNow();
    if (!ok) return;
    const where = source?.kind === 'local' ? `the folder "${source.label}"` : 'this browser';
    const file = this.activeFile();
    toast(file && !file.binary ? `Saved ${file.name} to ${where}` : `Workspace saved to ${where}`, { kind: 'success', timeout: 1800 });
  }

  format() {
    const file = this.activeFile();
    if (!file || file.readOnly) return;
    const runner = this.#deps.registry.runnerFor(file.path);
    const tabWidth = this.#deps.controller.ui.get('settings').tabWidth;
    const next = runner?.format ? runner.format(file.content, file) : formatSource(file.content, { tabWidth });
    if (typeof next === 'string' && next !== file.content) this.#parts.editor.replaceContent(next);
  }

  toggleConsole() {
    if (!this.canRun()) return;
    this.#layout.setConsoleOpen(!this.#deps.controller.ui.get('layout').consoleOpen);
  }

  openPalette() {
    const { controller } = this.#deps;
    openCommandPalette({ commands: this.#commands(), files: controller.tree.files(), onFile: (path) => controller.open(path) });
  }

  async openSettings() {
    const next = await openSettingsDialog(this.#deps.controller.ui.get('settings'));
    if (next) {
      this.#deps.controller.setSettings(next);
      toast('Settings saved', { kind: 'success', timeout: 1800 });
    }
  }

  openTour() {
    this.#closeTour?.();
    this.#closeTour = openWalkthrough(this.#ctx.dock, {
      navigate: (href) => this.navigate(href),
      hasFeature: (name) => this.hasFeature(name),
      onClose: () => { this.#closeTour = null; this.#deps.controller.store.markTourDone(); },
    });
  }

  /** Close the walkthrough without marking it as seen (the page is unmounting). */
  closeTour() { this.#closeTour?.(); }

  showShortcuts() {
    const lines = this.#commands().filter((c) => c.key).map((c) => `${c.key.padEnd(14)} ${c.label}`);
    alertDialog('Keyboard shortcuts', lines.join('\n'));
  }

  #ensureSidebar(panel) {
    const layout = this.#deps.controller.ui.get('layout');
    if (this.#parts.panels.active !== panel) this.#requestPanel(panel);
    else if (!layout.sidebarOpen) this.toggleSidebar();
  }
}
