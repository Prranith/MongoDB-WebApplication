/**
 * Browser preview of a .pptx: text boxes and pictures of every slide placed
 * at their positions (ported from the old workspace). Charts, shapes and
 * themes are not reproduced. JSZip is loaded only when a deck is opened.
 */
import { mimeFor } from '../domain/file-kinds.js';
import { fontSizePt, frameToPercent, normalizePptxTarget, relsPathFor, slideNames, slideSize } from '../domain/pptx.js';
import { jszip } from './archive.js';

/**
 * Render every slide of `blob` into `host`.
 * @param {Blob} blob
 * @param {HTMLElement} host
 * @param {{isCurrent?: () => boolean}} [options]  stop early when the user moved on
 * @returns {Promise<{slides: number, urls: string[]}>} object URLs created for pictures (revoke them later)
 */
export async function renderPptx(blob, host, { isCurrent = () => true } = {}) {
  const JSZip = await jszip();
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const names = slideNames(Object.keys(zip.files));
  if (!names.length) throw new Error('This presentation does not contain readable slides.');
  const parser = new DOMParser();
  const deck = { zip, page: slideSize(), urls: [],
    readXml: async (name) => parser.parseFromString(await zip.files[name].async('text'), 'application/xml') };
  if (zip.files['ppt/presentation.xml']) {
    const size = (await deck.readXml('ppt/presentation.xml')).getElementsByTagName('p:sldSz')[0];
    if (size) deck.page = slideSize(size.getAttribute('cx'), size.getAttribute('cy'));
  }

  host.classList.add('ws-pptx-content');
  for (let index = 0; index < names.length; index += 1) {
    if (!isCurrent()) break;
    host.appendChild(await renderSlide(deck, names[index], index));
  }
  return { slides: names.length, urls: deck.urls };
}

/** One slide: its number, text boxes and pictures (or a note when neither could be read). */
async function renderSlide(deck, name, index) {
  const xml = await deck.readXml(name);
  const slide = document.createElement('section');
  slide.className = 'ws-pptx-slide';
  slide.style.aspectRatio = `${deck.page.width} / ${deck.page.height}`;
  slide.append(Object.assign(document.createElement('div'), { className: 'ws-pptx-slide-number', textContent: `Slide ${index + 1}` }));
  slide.append(...textBoxes(xml, deck.page));
  slide.append(...await pictures(deck, xml, name, index));
  if (!slide.querySelector('.ws-pptx-text, .ws-pptx-image')) {
    slide.append(Object.assign(document.createElement('div'), {
      className: 'ws-pptx-empty', textContent: 'This slide has visual elements the browser preview cannot reproduce.' }));
  }
  return slide;
}

/** Positioned text of every shape that has some. */
function textBoxes(xml, page) {
  const boxes = [];
  for (const shape of xml.getElementsByTagName('p:sp')) {
    const paragraphs = [...shape.getElementsByTagName('a:p')]
      .map((p) => [...p.getElementsByTagName('a:t')].map((t) => t.textContent).join(''))
      .filter((line, i, all) => line || (i > 0 && i < all.length - 1));
    if (!paragraphs.some(Boolean)) continue;
    const text = document.createElement('div');
    text.className = 'ws-pptx-text';
    text.textContent = paragraphs.join('\n');
    const size = fontSizePt(shape.getElementsByTagName('a:rPr')[0]?.getAttribute('sz'));
    if (size) text.style.fontSize = `${size}pt`;
    place(text, frameOf(shape), page);
    boxes.push(text);
  }
  return boxes;
}

/** Positioned pictures embedded in the slide; their object URLs are collected in `deck.urls`. */
async function pictures(deck, xml, name, index) {
  const { zip } = deck;
  const images = [];
  const relationships = await readRelationships(zip, name, deck.readXml);
  for (const blip of xml.getElementsByTagName('a:blip')) {
    const target = relationships.get(blip.getAttribute('r:embed'));
    if (!target || !zip.files[target]) continue;
    const bytes = await zip.files[target].async('uint8array');
    const image = document.createElement('img');
    image.className = 'ws-pptx-image';
    image.src = URL.createObjectURL(new Blob([bytes], { type: mimeFor(target) }));
    deck.urls.push(image.src);
    image.alt = `Slide ${index + 1} picture`;
    place(image, frameOf(ancestor(blip, 'p:pic') ?? blip), deck.page);
    images.push(image);
  }
  return images;
}

async function readRelationships(zip, slideName, readXml) {
  const map = new Map();
  const relsName = relsPathFor(slideName);
  if (!zip.files[relsName]) return map;
  const folder = slideName.split('/').slice(0, -1).join('/');
  for (const rel of (await readXml(relsName)).getElementsByTagName('Relationship')) {
    if (rel.getAttribute('TargetMode') === 'External') continue;
    map.set(rel.getAttribute('Id'), normalizePptxTarget(rel.getAttribute('Target'), folder));
  }
  return map;
}

/** Offset/extent of the first <a:xfrm> under `node`, in EMU. */
function frameOf(node) {
  const transform = node.getElementsByTagName('a:xfrm')[0] ?? node.getElementsByTagName('p:xfrm')[0];
  const offset = transform?.getElementsByTagName('a:off')[0];
  const extent = transform?.getElementsByTagName('a:ext')[0];
  if (!offset || !extent) return null;
  return { x: offset.getAttribute('x'), y: offset.getAttribute('y'), cx: extent.getAttribute('cx'), cy: extent.getAttribute('cy') };
}

function place(element, emu, page) {
  const frame = emu && frameToPercent(emu, page);
  if (!frame) return;
  Object.assign(element.style, { left: `${frame.left}%`, top: `${frame.top}%`, width: `${frame.width}%`, height: `${frame.height}%` });
}

/** Nearest ancestor with a qualified tag name (closest() cannot match "p:pic"). */
function ancestor(node, name) {
  for (let current = node.parentNode; current && current.nodeType === 1; current = current.parentNode) {
    if (current.nodeName === name) return current;
  }
  return null;
}
