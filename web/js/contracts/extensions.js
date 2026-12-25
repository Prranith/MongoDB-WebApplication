/**
 * Extension points between features (ctx.extensions): one name per point and
 * the contract its provider implements. Features import the name from here
 * instead of repeating string literals, and depend on the contract, never on
 * the providing feature.
 *
 *   SHELL_NAV          NavRegistry        provided by shell; any feature adds a header link
 *   WORKSPACE_RUNNERS  WorkspaceRunners   provided by workspace; mongo, sql, code-runner, assistant register
 *   WORKSPACE_SESSION  WorkspaceSession   provided by workspace; meeting reads it to share the editor
 *
 * A consumer must work when the provider is absent: `ctx.extensions.get(name)`
 * returns null and the consumer hides that UI (Null-object behaviour).
 */

export const EXTENSION_POINTS = Object.freeze({
  SHELL_NAV: 'shell.nav',
  WORKSPACE_RUNNERS: 'workspace.runners',
  WORKSPACE_SESSION: 'workspace.session',
});

/**
 * @typedef {object} NavRegistry
 * @property {(item: NavItem) => void} add
 *
 * @typedef {object} NavItem
 * @property {string} id
 * @property {string} label
 * @property {string} href          app path, e.g. "/exams"
 * @property {string} [icon]        path under /assets/icons/
 * @property {number} [order]       lower first (workspace 10, exams 20, meetings 30)
 *
 * @typedef {object} WorkspaceSnapshot
 * @property {string} fileName
 * @property {string} language      a key of LANGUAGES in ui/code-editor.js
 * @property {string} content
 * @property {{line: number, ch: number}} cursor
 * @property {{top: number, left: number}} scroll
 *
 * @typedef {object} WorkspaceSession
 * @property {() => WorkspaceSnapshot|null} snapshot          the active file, or null when none is open
 * @property {(listener: (s: WorkspaceSnapshot|null) => void) => () => void} subscribe
 *           called on file switch, edit, cursor move or scroll; returns unsubscribe.
 *           Consumers throttle on their side.
 *
 * @typedef {import('./workspace.js').WorkspaceRunners} WorkspaceRunners
 */
