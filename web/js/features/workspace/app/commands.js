/**
 * Every IDE action as a command, shared by the menu bar, the command
 * palette (Ctrl+K) and keyboard shortcuts, so each exists exactly once.
 */

/**
 * @typedef {object} Command
 * @property {string} id
 * @property {string} label
 * @property {string} menu                 menu bar group
 * @property {string} [key]                shown in menus; matched by shortcuts
 * @property {string[]} [keys]             extra shortcut spellings
 * @property {() => void} run
 * @property {() => boolean} [enabled]
 * @property {boolean} [separatorBefore]
 */

export const MENUS = ['File', 'Edit', 'View', 'Run', 'Terminal', 'Help'];

/**
 * @param {object} ws  the mounted workspace page (see views/page.js)
 * @returns {Command[]}
 */
export function buildCommands(ws) {
  const hasFile = () => Boolean(ws.activeFile());
  const editable = () => Boolean(ws.activeFile() && !ws.activeFile().readOnly);
  const runnable = () => ws.canRun();
  /** A file command (app/file-commands.js registry: id, label, run) placed in the File menu. */
  const fileCommand = (id, extra = {}) => ({ ...ws.fileCommand(id), menu: 'File', ...extra });
  return [
    { id: 'file.new', menu: 'File', label: 'New File', key: 'Ctrl+N', keys: ['Alt+N'], run: () => ws.newFile() },
    { id: 'file.newFolder', menu: 'File', label: 'New Folder', run: () => ws.newFolder() },
    fileCommand('file.openFolder', { key: 'Ctrl+Shift+O', separatorBefore: true }),
    fileCommand('file.closeFolder', { enabled: () => ws.hasFolder() }),
    { id: 'file.save', menu: 'File', label: 'Save', key: 'Ctrl+S', run: () => ws.save(), separatorBefore: true },
    fileCommand('file.import', { separatorBefore: true }),
    fileCommand('file.importZip'),
    fileCommand('file.exportZip'),
    { id: 'file.close', menu: 'File', label: 'Close Editor', key: 'Alt+W', run: () => ws.closeActive(), enabled: hasFile, separatorBefore: true },
    { id: 'go.home', menu: 'File', label: 'Home Page', run: () => ws.navigate('/'), separatorBefore: true },
    { id: 'go.exams', menu: 'File', label: 'Exam Portal', run: () => ws.navigate('/exams'), enabled: () => ws.hasFeature('exam') },
    { id: 'go.meetings', menu: 'File', label: 'Meetings', run: () => ws.navigate('/meetings'), enabled: () => ws.hasFeature('meeting') },

    { id: 'edit.undo', menu: 'Edit', label: 'Undo', key: 'Ctrl+Z', run: () => ws.editorCommand('undo'), enabled: editable, shortcut: false },
    { id: 'edit.redo', menu: 'Edit', label: 'Redo', key: 'Ctrl+Y', run: () => ws.editorCommand('redo'), enabled: editable, shortcut: false },
    { id: 'edit.format', menu: 'Edit', label: 'Format Document', key: 'Alt+F', run: () => ws.format(), enabled: editable, separatorBefore: true },
    { id: 'edit.comment', menu: 'Edit', label: 'Toggle Line Comment', key: 'Ctrl+/', run: () => ws.editorCommand('toggleComment'), enabled: editable, shortcut: false },
    { id: 'edit.selectAll', menu: 'Edit', label: 'Select All', key: 'Ctrl+A', run: () => ws.editorCommand('selectAll'), enabled: hasFile, shortcut: false },
    { id: 'edit.settings', menu: 'Edit', label: 'Settings…', key: 'Ctrl+,', run: () => ws.openSettings(), separatorBefore: true },

    { id: 'view.files', menu: 'View', label: 'Explorer', key: 'Ctrl+Shift+E', run: () => ws.showPanel('files') },
    { id: 'view.databases', menu: 'View', label: 'Database Explorer', run: () => ws.showPanel('databases'), enabled: () => ws.hasPanel('databases') },
    { id: 'view.history', menu: 'View', label: 'Run History', run: () => ws.showPanel('history') },
    { id: 'view.guide', menu: 'View', label: 'Guides & Snippets', run: () => ws.showPanel('guide') },
    { id: 'view.search', menu: 'View', label: 'Search Workspace', key: 'Ctrl+Shift+F', run: () => ws.showPanel('search') },
    { id: 'view.sidebar', menu: 'View', label: 'Toggle Sidebar', key: 'Ctrl+B', run: () => ws.toggleSidebar(), separatorBefore: true },
    { id: 'view.palette', menu: 'View', label: 'Command Palette', key: 'Ctrl+K', keys: ['Ctrl+Shift+P', 'F1'], run: () => ws.openPalette() },
    ...ws.tools().map((tool, index) => ({ id: `view.tool.${tool.id}`, menu: 'View', label: `Toggle ${tool.label}`,
      run: () => ws.toggleTool(tool.id), separatorBefore: index === 0 })),

    { id: 'run.run', menu: 'Run', label: 'Run File', key: 'Ctrl+Enter', keys: ['F5'], run: () => ws.run(), enabled: runnable },
    { id: 'run.stop', menu: 'Run', label: 'Stop', key: 'Shift+F5', run: () => ws.stop(), enabled: () => ws.isRunning() },

    { id: 'console.toggle', menu: 'Terminal', label: 'Toggle Console Panel', key: 'Ctrl+`', run: () => ws.toggleConsole(), enabled: runnable },
    { id: 'console.clear', menu: 'Terminal', label: 'Clear Console', key: 'Ctrl+L', run: () => ws.clearConsole(), enabled: runnable, separatorBefore: true },

    { id: 'help.tour', menu: 'Help', label: 'Welcome Walkthrough', run: () => ws.openTour() },
    { id: 'help.shortcuts', menu: 'Help', label: 'Keyboard Shortcuts', run: () => ws.showShortcuts() },
    { id: 'help.guides', menu: 'Help', label: 'Guides', run: () => ws.showPanel('guide'), separatorBefore: true },
  ];
}

/** Normalise a keyboard event to the "Ctrl+Shift+K" form used by commands. */
export function eventKey(event) {
  const parts = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  let key = event.key;
  if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
  if (event.altKey && /^Key[A-Z]$/.test(event.code ?? '')) key = event.code.slice(3); // Alt+F on macOS types "ƒ"
  if (key === '~' && event.code === 'Backquote') key = '`';
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(key)) return '';
  parts.push(key);
  return parts.join('+');
}

/** Map of shortcut -> command for quick lookup (commands with `shortcut: false` stay editor-native). */
export function shortcutMap(commands) {
  const map = new Map();
  for (const command of commands) {
    if (command.shortcut === false) continue;
    for (const key of [command.key, ...(command.keys ?? [])].filter(Boolean)) map.set(key.toUpperCase(), command);
  }
  return map;
}
