/**
 * The UI port presenters and services receive by injection (ctx.ui), so they
 * stay DOM-free and tests pass a recording fake.
 *
 * Pattern: Port (Hexagonal / Dependency Inversion). The browser Adapter is
 * ui/browser-ui.js. (JSDoc only; nothing here runs.)
 *
 * @typedef {object} UiPort
 * @property {(message: string, options?: {kind?: 'info'|'success'|'error'|'warning', timeout?: number}) => (() => void)} toast
 * @property {(error: unknown, fallback?: string) => (() => void)} toastError
 * @property {(title: string, body?: string, options?: {confirmLabel?: string, danger?: boolean}) => Promise<boolean>} confirm
 * @property {(title: string, options?: {value?: string, placeholder?: string, confirmLabel?: string}) => Promise<string|null>} prompt
 * @property {(title: string, body?: string) => Promise<unknown>} alert
 * @property {(host: HTMLElement, options?: {compact?: boolean, label?: string}) => {update: Function, finish: Function}} progressBar
 */

/** Member names every UiPort implementation provides. */
export const UI_PORT_MEMBERS = Object.freeze(['toast', 'toastError', 'confirm', 'prompt', 'alert', 'progressBar']);
