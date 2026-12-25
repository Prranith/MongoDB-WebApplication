# Workspace extension points

The workspace feature owns the IDE page (`/workspace`, `/workspace/databases`,
`/workspace/history`, `/workspace/guide`, `/workspace/search`) and lets other
features plug in through two extensions:

| Extension            | Type                                   | Use it to                                   |
|----------------------|----------------------------------------|---------------------------------------------|
| `workspace.runners`  | `WorkspaceRunners` (js/contracts/workspace.js) | run files, add side-panel sections, add docked tools |
| `workspace.session`  | `WorkspaceSession` (js/contracts/extensions.js) | read the active file (e.g. a meeting shares it) |

Contributors depend only on these contracts (types in `web/js/contracts/`),
never on workspace modules. They must come after `workspace` in the feature
manifest and should do nothing when the extension is missing:

```js
import { EXTENSION_POINTS } from '../../contracts/extensions.js';

setup(ctx) {
  const registry = ctx.extensions.get(EXTENSION_POINTS.WORKSPACE_RUNNERS);
  if (!registry) return;
  registry.register(myRunner);
}
```

Every `register` / `addSection` / `addTool` call returns an unregister function.

## Runners

A runner makes files with given extensions runnable. Files without a runner
open as plain editors (no Run button, no console).

```js
registry.register({
  id: 'mongo',                       // unique
  label: 'MongoDB',                  // status bar, history
  extensions: ['mongodb', 'mongo'],  // lower-case, no dot; one runner per extension
  language: 'mongodb',               // optional editor language (default: from the extension)
  stdin: false,                      // true: the console shows an Input tab
  hint: (cm, language) => ...,       // optional CodeMirror hint provider for these files
  format: (source, file) => source,  // optional Alt+F formatter
  views: [{ id: 'notebook', label: 'Notebook', mount(host, { file, workbench }) { return cleanup; } }],
  defaultView: 'notebook',           // optional: view used the first time a file opens
  describe: (file) => ({ label: 'MongoDB · practice_db', detail: '...', state: 'ready' }), // status bar
  attach: (workbench) => { ... },    // called once with the WorkbenchApi (subscribe to file events here)
  async run(file, ctx) { ...; return { ok: true, status: 'ok', durationMs, count }; },
});
```

`run(file, ctx)` is called when the user presses Run / Ctrl+Enter / F5 on a file
the runner owns. The workspace handles the Run/Stop button, history, the status
bar and unexpected exceptions (they are logged and shown as a failed run).

`file` is `{ path, name, content, language }` (saved before the run).

`ctx` (`RunContext`):

| Field            | Meaning |
|------------------|---------|
| `console`        | `RunConsole` (below) |
| `signal`         | `AbortSignal`, aborted when the user presses Stop (pass it to `ctx.api` calls; rethrow `AbortError`) |
| `onProgress(e)`  | mirror NDJSON progress events (`{stage, percent, label, detail}`) in the status bar |
| `settings`       | `{ maxResults }` from the settings dialog |
| `view`           | active view id: `'editor'` or one of the runner's `views` |
| `selection`      | selected text in the editor (`''` when none) |
| `selectionLine`  | 0-based line where the selection starts (map error lines back to the file) |
| `markLines(m)`   | mark lines in the editor: `[{ line (1-based), message, kind: 'error'|'warning'|'info' }]`; cleared on the next run |
| `workbench`      | the `WorkbenchApi` |

`RunConsole` (the console was cleared and opened on Output before `run`):

| Member                     | Meaning |
|----------------------------|---------|
| `output`                   | element for results; append your own child element so delegated listeners die with it |
| `progressHost`             | element in the console header for `createProgressBar` |
| `stdin`                    | Input tab text (only when `stdin: true`) |
| `setStatus(text, kind)`    | status line; kind `info`, `running`, `ok`, `error`, `warning` |
| `setMeta({durationMs, count, label})` | timing / count chips |
| `log(line, kind)`          | append to the Logs tab |
| `show(tab)`                | switch to `output`, `input` or `logs` |

Return a `RunSummary` `{ ok, status?, durationMs?, count?, source? }`; it is
recorded in History (`source` defaults to the file content).

## Sections

Sections are collapsible blocks in a side panel. Slots: `databases`
(Databases panel) and `guide` (Guide panel; the workspace adds the guide links
itself at order 0).

```js
registry.addSection('databases', {
  id: 'mongo-explorer', title: 'MongoDB · practice_db', order: 10,
  mount(host, workbench) { ...; return cleanup; },   // mounted once, lazily, while the page is open
});
```

## Tools

Tools are panels docked to the right of the editor (toggle buttons in the
editor toolbar and the View menu). A tool mounts when first opened and keeps
its state while hidden; it is unmounted when the page closes.

```js
registry.addTool({ id: 'assistant', label: 'CodeLeaf AI', icon: '/assets/...png', order: 10, launcher: true, mount(host, workbench) { return cleanup; } });
```

`launcher: true` also shows a floating, draggable round button (the tool's icon)
in the IDE while the tool is closed; its position is remembered per browser.

Inside the tool panel the workspace's global shortcuts are disabled
(`data-ws-keys="local"`), so Ctrl+Enter etc. belong to the tool.

## WorkbenchApi

What runners, views, sections and tools may do with the IDE
(app/workbench-api.js):

| Member | Meaning |
|--------|---------|
| `accountId()` | current account id (`'guest'` when signed out) |
| `activeFile()` / `readFile(path)` | `{ path, name, content, language, readOnly, binary }` or null (binary files have `content: ''`, `previewKind`, `size`) |
| `listFiles()` | `[{ path, name }]` |
| `openFile(path)` | open a tab; false when missing |
| `createFile(name, content)` | create a uniquely named file in the root and open it; returns its path |
| `writeFile(path, content)` | replace a file's content (open editors follow) |
| `insertText(text)` | insert at the active editor's cursor |
| `replaceContent(text)` | replace the active file as one undo step |
| `undo()` | undo in the active editor |
| `revealLine(line)` | scroll to and select a 1-based line |
| `markLines(owner, markers)` | gutter markers on the active document, per owner (`[]` clears) |
| `openPreview({ id, title, content, language })` | read-only tab (sample documents, previews) |
| `storage(namespace)` | `LocalStore` scoped to the feature and the current account |
| `on(event, handler)` | `active` (file), `file:changed` `{path, content, source}`, `file:renamed` `{from, to}`, `file:deleted` `{path}`, `account` `{accountId}`; returns unsubscribe |
| `run()` | run the active file (as if the user pressed Run) |
| `showPanel(panel)` | `files`, `databases`, `history`, `guide`, `search` |
| `closeTool(id)` | close the docked tool if `id` is open |

Files and per-feature storage are namespaced by account; after an
`account` event, re-read anything you cached from `storage()`.

## Where files live (FileSource)

The controller keeps an in-memory `FileTree` and hands every change to a
`FileSource` (services/sources/file-source.js), so the tree, editor and
contributions do not care where files are stored:

| Source              | Storage                                                                 | Writable |
|---------------------|-------------------------------------------------------------------------|----------|
| `BrowserFileSource` | text in localStorage (`codeleaf:workspace:<account>:files`), binaries as Blobs in IndexedDB `codeleaf-workspace-files` | yes |
| `LocalFolderSource` | a folder on disk (File System Access API); the handle is kept per account in IndexedDB `codeleaf-workspace-folders` and reopened at start-up, or offered as "Reconnect" when the browser asks for permission again | yes |
| `SnapshotSource`    | read-only copy from `<input webkitdirectory>` where the API is missing ("Copy into browser workspace" to edit) | no |

`app/sources.js` (SourceManager) switches between them; `services/folder-access.js`
wraps the picker, permissions and handle storage. Binary files (images, video,
audio, PDF, PPTX, office documents) open in a preview pane (views/file-preview.js)
instead of the editor; the file kinds are decided in domain/file-kinds.js.
A file source never receives preview tabs (`openPreview`).

## Session

`workspace.session` gives read-only access to what the user is editing:

```js
const session = ctx.extensions.get('workspace.session');
session.snapshot();   // { fileName, language, content, cursor: {line, ch}, scroll: {top, left} } or null
const off = session.subscribe(() => ...);  // edits, cursor moves, tab switches
```
