/**
 * PPTX package rules (pure), used by the slide preview: where slides and
 * their relationship files live, how relationship targets resolve, and how
 * DrawingML sizes (EMU) map to the page.
 */

export const EMU_PER_INCH = 914400;
/** 16:9 default when ppt/presentation.xml has no slide size. */
export const DEFAULT_SLIDE_SIZE = Object.freeze({ width: 13.333, height: 7.5 });

const SLIDE_NAME = /^ppt\/slides\/slide(\d+)\.xml$/i;

/** Slide part names in presentation order (slide2 before slide10). */
export function slideNames(names) {
  return [...names]
    .filter((name) => SLIDE_NAME.test(name))
    .sort((a, b) => Number(a.match(SLIDE_NAME)[1]) - Number(b.match(SLIDE_NAME)[1]));
}

/** "ppt/slides/slide3.xml" -> "ppt/slides/_rels/slide3.xml.rels". */
export function relsPathFor(partName) {
  const parts = String(partName).split('/');
  const file = parts.pop();
  return [...parts, '_rels', `${file}.rels`].join('/');
}

/**
 * Resolve a relationship Target to a part name in the package.
 * Relative targets resolve against the folder of the part that owns the
 * relationship ("../media/image1.png" from ppt/slides -> "ppt/media/image1.png");
 * absolute targets ("/ppt/media/x.png") start at the package root.
 * @param {string} target
 * @param {string} [baseFolder]  folder of the owning part
 */
export function normalizePptxTarget(target, baseFolder = 'ppt/slides') {
  const value = String(target ?? '').replace(/\\/g, '/');
  const start = value.startsWith('/') ? [] : String(baseFolder).split('/');
  const normalized = [];
  for (const part of [...start, ...value.split('/')]) {
    if (!part || part === '.') continue;
    if (part === '..') normalized.pop();
    else normalized.push(part);
  }
  return normalized.join('/');
}

/** Slide size in inches from <p:sldSz cx cy> (EMU), with sane fallbacks. */
export function slideSize(cx, cy) {
  const width = Number(cx) / EMU_PER_INCH;
  const height = Number(cy) / EMU_PER_INCH;
  return {
    width: Number.isFinite(width) && width >= 1 ? width : DEFAULT_SLIDE_SIZE.width,
    height: Number.isFinite(height) && height >= 1 ? height : DEFAULT_SLIDE_SIZE.height,
  };
}

/**
 * A shape's frame as percentages of the slide (for absolute positioning).
 * @param {{x: number, y: number, cx: number, cy: number}} emu  offset and extent in EMU
 * @param {{width: number, height: number}} page               slide size in inches
 * @returns {{left: number, top: number, width: number, height: number}|null}
 */
export function frameToPercent({ x, y, cx, cy }, page) {
  const values = [x, y, cx, cy].map(Number);
  if (values.some((v) => !Number.isFinite(v))) return null;
  const [ox, oy, ex, ey] = values.map((v) => v / EMU_PER_INCH);
  return { left: (ox / page.width) * 100, top: (oy / page.height) * 100, width: (ex / page.width) * 100, height: (ey / page.height) * 100 };
}

/** <a:rPr sz="2400"> is hundredths of a point; never below 8pt. */
export const fontSizePt = (sz) => (Number(sz) > 0 ? Math.max(8, Number(sz) / 100) : null);
