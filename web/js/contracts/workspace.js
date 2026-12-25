/**
 * Workspace contracts: the SPI that features plug into the IDE through.
 *
 * Runners (code-runner, mongo, sql), side-panel sections and docked tools
 * (assistant) depend on these types, never on workspace internals; the
 * workspace implements them (RunnerRegistry, createWorkbenchApi). Mirrors
 * the backend's codeleaf/contracts. Types only, plus the slot names.
 */

/** Side-panel slots a Section can be added to. */
export const SECTION_SLOTS = Object.freeze(['databases', 'guide']);

/**
 * @typedef {object} RunnerFile
 * @property {string} path
 * @property {string} name
 * @property {string} content
 * @property {string} language   editor language key
 *
 * @typedef {object} RunConsole
 * @property {HTMLElement} output          result area; cleared before each run
 * @property {HTMLElement} progressHost    place for createProgressBar (inside the console header)
 * @property {string} stdin                text of the Input tab ('' when the runner has no stdin)
 * @property {(text: string, kind?: 'info'|'running'|'ok'|'error'|'warning') => void} setStatus
 * @property {(meta: {durationMs?: number, count?: number|null, label?: string}) => void} setMeta
 * @property {(line: string, kind?: 'info'|'ok'|'error'|'warning') => void} log     append to the Logs tab
 * @property {(tab: 'output'|'input'|'logs') => void} show
 *
 * @typedef {object} RunContext
 * @property {RunConsole} console
 * @property {(event: object) => void} onProgress   NDJSON progress events, mirrored in the status bar
 * @property {AbortSignal} signal                   aborted when the user presses Stop
 * @property {{maxResults: number}} settings
 * @property {string} view                          active editor view id ("editor" or a runner view id)
 * @property {string} selection                     selected text in the editor ('' when none)
 * @property {number} selectionLine                 0-based editor line where the selection starts (0 when none)
 * @property {(markers: LineMarker[]) => void} markLines  highlight lines in the editor (e.g. an error position)
 * @property {WorkbenchApi} workbench
 *
 * @typedef {object} LineMarker
 * @property {number} line            1-based
 * @property {string} [message]
 * @property {'error'|'warning'|'info'} [kind]
 *
 * @typedef {object} RunSummary
 * @property {boolean} ok
 * @property {string} [status]
 * @property {number} [durationMs]
 * @property {number|null} [count]
 * @property {string} [source]        what to keep in history (defaults to the file content)
 *
 * @typedef {object} RunnerView
 * @property {string} id
 * @property {string} label
 * @property {(host: HTMLElement, ctx: {file: RunnerFile, workbench: WorkbenchApi}) => (() => void)|void} mount
 *
 * @typedef {object} Runner
 * @property {string} id                       unique ("mongo", "sql", "code")
 * @property {string} label                    shown in the status bar and history
 * @property {string[]} extensions             lower-case, no dot: ["mongodb", "mongo"]
 * @property {(file: RunnerFile, ctx: RunContext) => Promise<RunSummary>} run
 * @property {string} [language]               editor language override (default: from the extension)
 * @property {boolean} [stdin]                 show the Input tab
 * @property {(cm: object, language: string) => object|null} [hint]   CodeMirror hint provider
 * @property {(source: string, file: RunnerFile) => string} [format]   Alt+F
 * @property {RunnerView[]} [views]            extra editor views (SQL notebook)
 * @property {string} [defaultView]            view id used the first time a file opens
 * @property {(file: RunnerFile) => {label: string, detail?: string, state?: 'ready'|'warming'|'offline'}} [describe]
 * @property {(workbench: WorkbenchApi) => void} [attach]   called once on registration with the WorkbenchApi
 *
 * @typedef {object} Section
 * @property {string} id
 * @property {string} title
 * @property {number} [order]
 * @property {(host: HTMLElement, workbench: WorkbenchApi) => (() => void)|void} mount
 *
 * @typedef {object} Tool
 * @property {string} id
 * @property {string} label
 * @property {string} [icon]                   URL of an icon
 * @property {number} [order]
 * @property {(host: HTMLElement, workbench: WorkbenchApi) => (() => void)|void} mount
 */

/**
 * @typedef {object} WorkbenchApi
 * @property {() => string} accountId
 * @property {() => object|null} activeFile                 {path, name, content, language, readOnly}
 * @property {(path: string) => object|null} readFile
 * @property {() => Array<{path: string, name: string}>} listFiles
 * @property {(path: string) => boolean} openFile
 * @property {(name: string, content?: string) => string} createFile   unique name in the root; opens it
 * @property {(path: string, content: string) => boolean} writeFile
 * @property {(text: string) => void} insertText             at the cursor of the active editor
 * @property {(text: string) => boolean} replaceContent      whole active file, one undo step
 * @property {() => boolean} undo
 * @property {(line: number) => void} revealLine             1-based
 * @property {(owner: string, markers: Array<{line: number, message?: string, kind?: string}>) => void} markLines
 * @property {(preview: {id: string, title: string, content: string, language?: string}) => void} openPreview
 * @property {(namespace: string) => import('../core/storage.js').LocalStore} storage   current account
 * @property {(event: 'active'|'file:changed'|'file:renamed'|'file:deleted'|'account', handler: Function) => () => void} on
 * @property {() => void} run                                run the active file
 * @property {(panel: string) => void} showPanel             files | databases | history | guide | search
 * @property {(id?: string) => void} closeTool                close the docked tool (only if `id` is the open one)
 */

/**
 * The "workspace.runners" extension point (implemented by RunnerRegistry).
 * @typedef {object} WorkspaceRunners
 * @property {(runner: Runner) => () => void} register
 * @property {(slot: string, section: Section) => () => void} addSection
 * @property {(tool: Tool) => () => void} addTool
 */
