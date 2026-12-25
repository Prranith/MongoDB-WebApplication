/**
 * Which tile goes where, as pure data (the stage view only applies it).
 *
 *  - solo:         nobody else here: your own video fills the area;
 *  - gallery:      everyone in a uniform grid, you first; more than 9 people
 *                  shows 8 tiles and a "+N Others" tile that opens a paged viewer;
 *  - spotlight:    a pinned person (or you) fills the stage, others in a filmstrip;
 *  - presentation: a shared screen or editor fills the stage, cameras in a
 *                  filmstrip and your own video in a draggable picture-in-picture.
 */

export const SELF = 'self';
export const GALLERY_MAX = 9;
export const OTHERS_PAGE_SIZE = 16;

/**
 * @typedef {{kind: 'screen'|'editor', peerId: string}} Presentation  peerId may be SELF
 * @typedef {object} Layout
 * @property {'solo'|'gallery'|'spotlight'|'presentation'} mode
 * @property {{kind: 'tile', id: string}|{kind: 'screen'|'editor', peerId: string}|null} stage
 * @property {string[]} grid       tile ids (SELF or peer ids) in the grid / filmstrip
 * @property {string[]} overflow   tile ids behind the "Others" tile (gallery only)
 * @property {boolean} selfPip     your tile floats as a picture-in-picture
 */

/**
 * @param {object} input
 * @param {string[]} input.peers             remote peer ids, in display order
 * @param {string|null} [input.pinned]       SELF, a peer id, or null
 * @param {Presentation|null} [input.presentation]
 * @returns {Layout}
 */
export function computeLayout({ peers, pinned = null, presentation = null }) {
  if (presentation) {
    return { mode: 'presentation', stage: { kind: presentation.kind, peerId: presentation.peerId },
      grid: [...peers], overflow: [], selfPip: true };
  }
  if (!peers.length) {
    return { mode: 'solo', stage: { kind: 'tile', id: SELF }, grid: [], overflow: [], selfPip: false };
  }
  const everyone = [SELF, ...peers];
  if (pinned && everyone.includes(pinned)) {
    return { mode: 'spotlight', stage: { kind: 'tile', id: pinned },
      grid: everyone.filter((id) => id !== pinned), overflow: [], selfPip: false };
  }
  if (everyone.length > GALLERY_MAX) {
    return { mode: 'gallery', stage: null, grid: everyone.slice(0, GALLERY_MAX - 1),
      overflow: everyone.slice(GALLERY_MAX - 1), selfPip: false };
  }
  return { mode: 'gallery', stage: null, grid: everyone, overflow: [], selfPip: false };
}

/**
 * Grid density class for a gallery of `count` tiles (one tile per cell).
 * @param {number} count tiles in the grid, including the Others tile
 */
export function galleryClass(count) {
  if (count <= 1) return 'g1';
  if (count <= 2) return 'g2';
  if (count <= 4) return 'g4';
  if (count <= 6) return 'g6';
  return 'g9';
}

/**
 * One page of the "Others" viewer.
 * @param {string[]} ids
 * @param {number} page zero-based; wrapped into range
 * @returns {{ids: string[], page: number, pages: number}}
 */
export function othersPage(ids, page) {
  const pages = Math.max(1, Math.ceil(ids.length / OTHERS_PAGE_SIZE));
  const current = ((Math.trunc(page) % pages) + pages) % pages;
  const start = current * OTHERS_PAGE_SIZE;
  return { ids: ids.slice(start, start + OTHERS_PAGE_SIZE), page: current, pages };
}

/**
 * Who presents: a screen share wins over an editor share; your own share wins
 * over someone else's (you see your screen locally).
 * @param {{screen: boolean, editor: boolean}} self
 * @param {Array<{peerId: string, screen: boolean, editor: boolean}>} peers in order
 * @param {{following: boolean}} follow  whether you follow a remote editor share
 * @returns {Presentation|null}
 */
export function choosePresentation(self, peers, { following }) {
  if (self.screen) return { kind: 'screen', peerId: SELF };
  const screen = peers.find((p) => p.screen);
  if (screen) return { kind: 'screen', peerId: screen.peerId };
  const editor = peers.find((p) => p.editor);
  if (editor && following) return { kind: 'editor', peerId: editor.peerId };
  return null;
}

/**
 * Keep a drag position inside the area (4px margin).
 * @returns {{left: number, top: number}}
 */
export function clampPosition({ left, top }, { width, height }, area) {
  return {
    left: Math.max(4, Math.min(left, area.width - width - 4)),
    top: Math.max(4, Math.min(top, area.height - height - 4)),
  };
}
