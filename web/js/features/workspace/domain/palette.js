/**
 * PaletteModel (Presentation Model of the command palette): the entries
 * (enabled commands, then files), ranking by the typed query and the
 * selected row. Pure; views/command-palette.js only draws it and forwards
 * keys.
 */

export const MAX_ITEMS = 40;

/** Fuzzy-ish score: all characters in order; earlier and tighter matches score higher. -1 = no match. */
export function matchScore(text, query) {
  const haystack = text.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const direct = haystack.indexOf(needle);
  if (direct >= 0) return 1000 - direct;
  let position = -1;
  let gaps = 0;
  for (const char of needle) {
    const next = haystack.indexOf(char, position + 1);
    if (next < 0) return -1;
    gaps += next - position - 1;
    position = next;
  }
  return 500 - gaps;
}

/**
 * @typedef {object} PaletteEntry
 * @property {'command'|'file'} kind
 * @property {string} label
 * @property {string} [hint]
 * @property {() => void} run
 */

export class PaletteModel {
  /** @type {PaletteEntry[]} */
  #entries;
  /** @type {PaletteEntry[]} */
  items = [];
  selected = 0;

  /**
   * @param {{commands: import('../app/commands.js').Command[], files: Array<{path: string}>, onFile: (path: string) => void}} options
   */
  constructor({ commands, files, onFile }) {
    this.#entries = [
      ...commands.filter((c) => !c.enabled || c.enabled()).map((c) => ({ kind: 'command', label: c.label, hint: c.key ?? c.menu, run: c.run })),
      ...files.map((f) => ({ kind: 'file', label: f.path, hint: 'Open file', run: () => onFile(f.path) })),
    ];
    this.filter('');
  }

  /** Rank entries for `query` (files sink below commands until something is typed); keeps the selection in range. */
  filter(query) {
    this.items = this.#entries
      .map((entry) => ({ entry, score: matchScore(entry.label, query) - (entry.kind === 'file' && !query ? 2000 : 0) }))
      .filter(({ score }) => score > -1 || !query)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_ITEMS)
      .map(({ entry }) => entry);
    this.selected = Math.min(this.selected, Math.max(0, this.items.length - 1));
    return this.items;
  }

  /** A new query starts from the top. */
  search(query) {
    this.selected = 0;
    return this.filter(query);
  }

  /** Move the selection by `delta` rows (clamped). */
  move(delta) {
    this.selected = delta > 0 ? Math.min(this.items.length - 1, this.selected + delta) : Math.max(0, this.selected + delta);
  }

  /** The entry at `index`, or null. */
  at(index) { return this.items[index] ?? null; }
}
