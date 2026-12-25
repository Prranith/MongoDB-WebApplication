/**
 * Factory for the IDE's parts on one page mount: each view is built on its
 * layout region and told only the callbacks it needs. WorkspacePage supplies
 * the callbacks (`hooks`), so the parts never reference the page itself.
 */
import { ActivityBar } from './activity-bar.js';
import { ConsolePanel } from './console-panel.js';
import { EditorArea } from './editor-area.js';
import { Menubar } from './menubar.js';
import { SidePanels } from './side-panels.js';
import { StatusBar } from './status-bar.js';
import { TabBar } from './tab-bar.js';
import { ToolDock } from './tool-dock.js';
import { ToolLauncher } from './tool-launcher.js';

/**
 * @typedef {object} PartHooks
 * @property {() => object[]} commands               the current command list (menubar)
 * @property {(command: string) => void} onMenuAction
 * @property {(panel: string) => void} onPanel        activity bar
 * @property {() => void} onSettings
 * @property {(id: string) => void} toggleTool
 * @property {(action: string) => void} onEditorAction  empty-state buttons (import, open-folder, new file)
 * @property {() => void} closeConsole
 * @property {() => void} onPalette
 * @property {() => void} onLanguage
 * @property {(path: string, line?: number, column?: number) => void} reveal  open a file at a position
 */

/**
 * @param {HTMLElement} root  the mounted layout
 * @param {Record<string, HTMLElement>} regions
 * @param {{controller: object, registry: object, workbench: object, files: object}} deps
 * @param {PartHooks} hooks
 */
export function createPageParts(root, regions, { controller, registry, workbench, files }, hooks) {
  const menubar = new Menubar(regions.menubar, { commands: hooks.commands });
  menubar.onAction(hooks.onMenuAction);
  return {
    menubar,
    actbar: new ActivityBar(regions.actbar, { onPanel: hooks.onPanel, onSettings: hooks.onSettings }),
    panels: new SidePanels({ title: regions['sidebar-title'], actions: regions['sidebar-actions'], body: regions['sidebar-body'] },
      { controller, registry, workbench, actions: files, reveal: hooks.reveal }),
    tabs: new TabBar(regions.tabs, { controller }),
    editor: new EditorArea(regions.editor, { controller, registry, workbench,
      onToolToggle: hooks.toggleTool, onAction: hooks.onEditorAction }),
    console: new ConsolePanel(regions.console, {
      onClose: hooks.closeConsole,
      onStdin: (text) => controller.setStdin(controller.ui.get('active'), text),
      onZoom: (zoom) => controller.setLayout({ consoleZoom: zoom }),
    }),
    status: new StatusBar(regions.status, { onPalette: hooks.onPalette, onLanguage: hooks.onLanguage }),
    tools: new ToolDock(regions.tool, root.querySelector('[data-resize=tool]'), { workbench }),
    launcher: new ToolLauncher(root, { onOpen: hooks.toggleTool }),
  };
}
