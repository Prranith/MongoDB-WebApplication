/**
 * PageLayout: which regions of the mounted IDE are visible and how large
 * (side bar, console, docked tool), the activity bar, and the drag handles.
 * Sizes are remembered through the controller's layout state.
 */
import { attachResize } from './resize.js';

const CONSOLE_CLOSE_BELOW = 60;

export class PageLayout {
  #root;
  #controller;
  #registry;
  #parts;
  #can;
  #onConsoleChange;

  /**
   * @param {HTMLElement} root
   * @param {object} deps
   * @param {import('../app/controller.js').WorkspaceController} deps.controller
   * @param {import('../domain/runner-registry.js').RunnerRegistry} deps.registry
   * @param {object} deps.parts                    the page's view parts (editor, console, tools, panels, actbar)
   * @param {{run: () => boolean, panel: (p: string) => boolean, feature: (f: string) => boolean}} deps.can
   * @param {() => void} deps.onConsoleChange      the console opened or closed
   */
  constructor(root, { controller, registry, parts, can, onConsoleChange }) {
    this.#root = root;
    this.#controller = controller;
    this.#registry = registry;
    this.#parts = parts;
    this.#can = can;
    this.#onConsoleChange = onConsoleChange;
  }

  get #layout() { return this.#controller.ui.get('layout'); }

  /** Apply every remembered size and visibility. */
  apply() {
    const layout = this.#layout;
    this.#root.style.setProperty('--ws-sidebar-w', `${layout.sidebarWidth}px`);
    this.#root.style.setProperty('--ws-console-h', `${layout.consoleHeight}px`);
    this.#parts.console.setZoom(layout.consoleZoom);
    this.#parts.tools.setWidth(layout.toolWidth);
    this.#parts.editor.applySettings(this.#controller.ui.get('settings'));
    this.applySidebar();
    this.applyConsole();
    this.applyTool();
  }

  applySidebar() {
    const open = this.#layout.sidebarOpen;
    this.#root.querySelector('[data-region=sidebar]').hidden = !open;
    this.#root.querySelector('[data-resize=sidebar]').hidden = !open;
    this.renderActivity();
    this.#refreshEditor();
  }

  applyConsole() {
    const visible = this.#can.run() && this.#layout.consoleOpen;
    this.#root.querySelector('[data-region=console]').hidden = !visible;
    this.#root.querySelector('[data-resize=console]').hidden = !visible;
    this.#refreshEditor();
  }

  applyTool() {
    const tools = this.#registry.tools();
    const wanted = this.#layout.tool;
    this.#parts.tools.show(tools.find((tool) => tool.id === wanted) ?? null);
    this.#parts.editor.setTools(tools, this.#parts.tools.openId);
    this.#parts.launcher?.render(tools, this.#parts.tools.openId);
    this.#refreshEditor();
  }

  setConsoleOpen(open) {
    this.#controller.setLayout({ consoleOpen: open });
    this.applyConsole();
    this.#onConsoleChange();
  }

  toggleSidebar() {
    this.#controller.setLayout({ sidebarOpen: !this.#layout.sidebarOpen });
    this.applySidebar();
  }

  toggleTool(id) {
    const next = this.#parts.tools.openId === id ? null : id;
    this.#controller.setLayout({ tool: next });
    this.applyTool();
  }

  /** Close the docked tool; with an id, only when that tool is the open one. */
  closeTool(id) {
    const current = this.#parts.tools?.openId;
    if (!current || (id && id !== current)) return;
    this.toggleTool(current);
  }

  renderActivity() {
    if (!this.#parts.actbar) return;
    const panels = ['files', 'databases', 'history', 'guide', 'search'].filter((p) => this.#can.panel(p));
    const links = [
      this.#can.feature('exam') && { href: '/exams', label: 'Exam Portal', icon: 'exams' },
      this.#can.feature('meeting') && { href: '/meetings', label: 'Meetings', icon: 'meetings' },
    ].filter(Boolean);
    this.#parts.actbar.render({ panels, active: this.#layout.sidebarOpen ? this.#parts.panels?.active : null, links });
  }

  /** Drag handles for the side bar, console and tool dock; returns detach functions. */
  bindResizers() {
    const controller = this.#controller;
    const root = this.#root;
    const sidebar = root.querySelector('[data-region=sidebar]');
    const consoleEl = root.querySelector('[data-region=console]');
    const tool = root.querySelector('[data-region=tool]');
    return [
      attachResize(root.querySelector('[data-resize=sidebar]'), {
        axis: 'x', min: 170, max: () => Math.min(520, root.clientWidth * 0.5), start: () => sidebar.offsetWidth,
        apply: (w) => root.style.setProperty('--ws-sidebar-w', `${w}px`),
        end: (w) => { controller.setLayout({ sidebarWidth: w }); this.#parts.editor.refresh(); },
      }),
      attachResize(root.querySelector('[data-resize=console]'), {
        axis: 'y', invert: true, min: 0, max: () => root.clientHeight * 0.8, start: () => consoleEl.offsetHeight,
        apply: (h) => root.style.setProperty('--ws-console-h', `${Math.max(h, CONSOLE_CLOSE_BELOW)}px`),
        end: (h) => {
          if (h < CONSOLE_CLOSE_BELOW) {
            root.style.setProperty('--ws-console-h', `${this.#layout.consoleHeight}px`);
            this.setConsoleOpen(false);
          } else controller.setLayout({ consoleHeight: h });
          this.#parts.editor.refresh();
        },
      }),
      attachResize(root.querySelector('[data-resize=tool]'), {
        axis: 'x', invert: true, min: 280, max: () => Math.min(720, root.clientWidth * 0.6), start: () => tool.offsetWidth,
        apply: (w) => this.#parts.tools.setWidth(w),
        end: (w) => { controller.setLayout({ toolWidth: w }); this.#parts.editor.refresh(); },
      }),
    ];
  }

  #refreshEditor() {
    requestAnimationFrame(() => this.#parts.editor?.refresh());
  }
}
