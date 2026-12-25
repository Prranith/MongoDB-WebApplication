/**
 * Browser persistence for one account's workspace preferences (layout,
 * settings, run history, open tabs per file source, tour). Each account gets
 * its own namespace, guests share "guest", like the old accountStorageKey().
 * The files themselves belong to a FileSource (services/sources/).
 */
import { legacyStorage, LocalStore } from '../../../core/storage.js';

/** Device-wide: the walkthrough was shown once on this browser (any account). */
const DEVICE_TOUR_KEY = 'tour-seen';
/** The old app's walkthrough flag ("codeleaf_walkthrough_v1[:account]" = "done"). */
const LEGACY_TOUR_PREFIX = 'codeleaf_walkthrough_v1';

export const DEFAULT_SETTINGS = Object.freeze({
  fontFamily: "'JetBrains Mono'",
  fontSize: 13.5,
  fontUnit: 'px',
  tabWidth: 4,
  maxResults: 500,
});

export const DEFAULT_LAYOUT = Object.freeze({
  panel: 'files',
  sidebarOpen: true,
  sidebarWidth: 250,
  consoleOpen: true,
  consoleHeight: 240,
  consoleZoom: 1,
  tool: null,
  toolWidth: 380,
});

/** Stable id for the signed-in user, or "guest". */
export const accountIdOf = (user) => String(user?.id ?? user?.userId ?? user?.email ?? 'guest');

export class WorkspaceStore {
  #store;

  /** @param {string} accountId */
  constructor(accountId) {
    this.accountId = accountId || 'guest';
    this.#store = new LocalStore(`workspace:${this.accountId}`);
  }

  /**
   * Open tabs, active file, per-file view and stdin.
   * @param {string} [key]  one per file source (FileSource.sessionKey)
   */
  loadSession(key = 'session') {
    const value = this.#store.get(key, {}) ?? {};
    return {
      tabs: Array.isArray(value.tabs) ? value.tabs.filter((p) => typeof p === 'string') : [],
      active: typeof value.active === 'string' ? value.active : null,
      views: value.views && typeof value.views === 'object' ? value.views : {},
      stdin: value.stdin && typeof value.stdin === 'object' ? value.stdin : {},
    };
  }

  saveSession(session, key = 'session') { return this.#store.set(key, session); }

  loadLayout() { return { ...DEFAULT_LAYOUT, ...this.#store.get('layout', {}) }; }
  saveLayout(layout) { return this.#store.set('layout', layout); }

  loadSettings() { return sanitizeSettings(this.#store.get('settings', {})); }
  saveSettings(settings) { return this.#store.set('settings', sanitizeSettings(settings)); }

  loadHistory() { return this.#store.get('history', []); }
  saveHistory(history) { return this.#store.set('history', history.toJSON()); }

  /** This account finished or skipped the walkthrough. */
  get tourDone() { return this.#store.get('tour', false) === true; }

  /** True on the first visit of this browser: no account here has seen the walkthrough (old app's flag included). */
  get firstVisit() {
    if (this.tourDone || new LocalStore('workspace').get(DEVICE_TOUR_KEY, false) === true) return false;
    return !legacyTourDone();
  }

  markTourDone() {
    this.#store.set('tour', true);
    new LocalStore('workspace').set(DEVICE_TOUR_KEY, true);
  }

  /** Account-scoped storage for a contribution (mongo, sql...). */
  scoped(namespace) { return new LocalStore(`${namespace}:${this.accountId}`); }
}

/** Clamp settings to sane values (also used by the settings dialog). */
export function sanitizeSettings(value = {}) {
  const number = (input, fallback, min, max) => {
    const n = Number(input);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    fontFamily: typeof value.fontFamily === 'string' && value.fontFamily ? value.fontFamily : DEFAULT_SETTINGS.fontFamily,
    fontSize: number(value.fontSize, DEFAULT_SETTINGS.fontSize, 8, 40),
    fontUnit: value.fontUnit === 'pt' ? 'pt' : 'px',
    tabWidth: [2, 4, 8].includes(Number(value.tabWidth)) ? Number(value.tabWidth) : DEFAULT_SETTINGS.tabWidth,
    maxResults: Math.round(number(value.maxResults, DEFAULT_SETTINGS.maxResults, 1, 1000)),
  };
}

function legacyTourDone() {
  return legacyStorage.keys(LEGACY_TOUR_PREFIX).some((key) => legacyStorage.text(key) === 'done');
}
