/**
 * The resizable split between the question pane and the answer pane of the
 * exam paper. The ratio is the question pane's share of the width. DOM-free.
 */

export const DEFAULT_RATIO = 0.4;
export const MIN_RATIO = 0.2;
export const MAX_RATIO = 0.75;
const STEP = 0.02;
const PAGE_STEP = 0.1;

/** A usable ratio (stored values may be missing or corrupt). */
export function clampRatio(value) {
  const ratio = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(ratio)) return DEFAULT_RATIO;
  return Math.round(Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio)) * 1000) / 1000;
}

/** Ratio for a pointer at `clientX` over a layout box {left, width}. */
export function ratioAt(clientX, { left, width }) {
  if (!(width > 0)) return DEFAULT_RATIO;
  return clampRatio((clientX - left) / width);
}

/**
 * Keyboard control of the separator (WAI-ARIA window splitter): arrows move a
 * little, Page Up/Down a lot, Home/End to the limits, Enter restores the default.
 * @returns {number|null} the new ratio, or null when the key is not handled
 */
export function keyRatio(ratio, key) {
  return Object.hasOwn(KEY_MOVES, key) ? KEY_MOVES[key](clampRatio(ratio)) : null;
}

/** Key -> the ratio it moves to from the current one. */
const KEY_MOVES = Object.freeze({
  ArrowLeft: (r) => clampRatio(r - STEP),
  ArrowDown: (r) => clampRatio(r - STEP),
  ArrowRight: (r) => clampRatio(r + STEP),
  ArrowUp: (r) => clampRatio(r + STEP),
  PageDown: (r) => clampRatio(r - PAGE_STEP),
  PageUp: (r) => clampRatio(r + PAGE_STEP),
  Home: () => MIN_RATIO,
  End: () => MAX_RATIO,
  Enter: () => DEFAULT_RATIO,
});

/** CSS custom properties for the layout grid, plus the separator's aria value (percent). */
export function splitStyle(ratio) {
  const r = clampRatio(ratio);
  return { question: `${r}fr`, answer: `${Math.round((1 - r) * 1000) / 1000}fr`, percent: Math.round(r * 100) };
}
