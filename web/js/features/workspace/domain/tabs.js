/**
 * Open editor tabs (pure). The tab list and the active tab live in the
 * controller's UI store; these functions compute the next state so the rules
 * (where focus goes after a close, which tabs survive a rename or a source
 * switch, which tabs are remembered) are testable without a DOM.
 *
 * Preview tabs ("preview:<id>") hold generated, read-only content; they are
 * never stored and never reach a FileSource.
 */

const PREVIEW_PREFIX = 'preview:';

/** @typedef {{tabs: string[], active: string|null}} TabState */

export const isPreviewPath = (path) => String(path ?? '').startsWith(PREVIEW_PREFIX);
export const previewPath = (id) => `${PREVIEW_PREFIX}${id}`;

/** Tabs after opening `path` (appended once). */
export const withTab = (tabs, path) => (tabs.includes(path) ? tabs : [...tabs, path]);

/**
 * State after closing `path`, or null when it is not open. Closing the active
 * tab focuses the tab that took its place (or the new last one).
 * @param {TabState} state
 * @returns {(TabState & {wasActive: boolean})|null}
 */
export function withoutTab({ tabs, active }, path) {
  const index = tabs.indexOf(path);
  if (index < 0) return null;
  const next = tabs.filter((tab) => tab !== path);
  const wasActive = active === path;
  return { tabs: next, active: wasActive ? next[Math.min(index, next.length - 1)] ?? null : active, wasActive };
}

/**
 * Follow renamed paths.
 * @param {TabState} state
 * @param {Map<string, string>} moves  old path → new path
 * @returns {TabState}
 */
export function renamedTabs({ tabs, active }, moves) {
  return { tabs: tabs.map((tab) => moves.get(tab) ?? tab), active: moves.get(active) ?? active };
}

/**
 * Remembered tabs that still exist; the active tab falls back to the last one.
 * @param {TabState} saved
 * @param {(path: string) => boolean} exists
 * @returns {TabState}
 */
export function restoredTabs(saved, exists) {
  const tabs = saved.tabs.filter(exists);
  return { tabs, active: tabs.includes(saved.active) ? saved.active : tabs.at(-1) ?? null };
}

/** The part of the tab state worth remembering (no preview tabs). */
export function storableTabs({ tabs, active }) {
  return { tabs: tabs.filter((tab) => !isPreviewPath(tab)), active: isPreviewPath(active) ? null : active };
}
