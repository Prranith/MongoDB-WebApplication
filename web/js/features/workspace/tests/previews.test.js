import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyImport } from '../domain/archive-entries.js';
import { formatBytes, kindLabel, looksBinary, MAX_TEXT_BYTES, mimeFor, previewKindFor, storageKind } from '../domain/file-kinds.js';
import { FileTree, TreeError } from '../domain/file-tree.js';
import { EMU_PER_INCH, fontSizePt, frameToPercent, normalizePptxTarget, relsPathFor, slideNames, slideSize } from '../domain/pptx.js';

test('preview kinds: images, media, PDF, PPTX, other documents and text', () => {
  const cases = {
    'a/photo.PNG': 'image', 'x.jpeg': 'image', 'icon.svg': 'image', 'pic.webp': 'image',
    'clip.mp4': 'video', 'clip.webm': 'video', 'song.mp3': 'audio', 'voice.wav': 'audio',
    'paper.pdf': 'pdf', 'deck.pptx': 'pptx',
    'report.docx': 'document', 'old.ppt': 'document', 'sheet.xlsx': 'document', 'notes.odt': 'document',
    'main.py': null, 'data.csv': null, Makefile: null, 'archive.zip': null,
  };
  for (const [path, kind] of Object.entries(cases)) assert.equal(previewKindFor(path), kind, path);
});

test('preview kinds: MIME types and labels', () => {
  assert.equal(mimeFor('a.png'), 'image/png');
  assert.equal(mimeFor('a.PDF'), 'application/pdf');
  assert.equal(mimeFor('a.svg'), 'image/svg+xml');
  assert.match(mimeFor('d.pptx'), /presentationml/);
  assert.equal(mimeFor('a.unknown'), 'application/octet-stream');
  assert.equal(kindLabel('a.pdf'), 'PDF document');
  assert.equal(kindLabel('a.zip'), 'Binary file');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(5091), '5.0 KB');
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB');
});

test('storage kind: text by name, binary by type or size, unknown names are sniffed', () => {
  assert.equal(storageKind('main.py', 10), 'text');
  assert.equal(storageKind('Dockerfile', 10), 'text');
  assert.equal(storageKind('logo.png', 10), 'binary');
  assert.equal(storageKind('lib.so', 10), 'binary');
  assert.equal(storageKind('huge.py', MAX_TEXT_BYTES + 1), 'binary');
  assert.equal(storageKind('notes.rando', 10), 'sniff');
  assert.equal(looksBinary(new TextEncoder().encode('hello\nworld\t!')), false);
  assert.equal(looksBinary(new Uint8Array([104, 0, 105])), true);
  assert.equal(looksBinary(new Uint8Array([1, 2, 3, 4, 5, 6, 65])), true);
  assert.equal(looksBinary(new Uint8Array([])), false);
});

test('import rules keep binaries (up to 25 MB) and flag unknown types for sniffing', () => {
  assert.deepEqual(classifyImport('pics/a.png', 1000), { keep: true, path: 'pics/a.png', kind: 'binary' });
  assert.deepEqual(classifyImport('x.rando', 10), { keep: true, path: 'x.rando', kind: 'sniff' });
  assert.equal(classifyImport('big.mp4', 30 * 1024 * 1024).keep, false);
  assert.equal(classifyImport('.git/config', 10).keep, false);
});

test('file tree: binary entries keep their size, survive JSON and renames, and refuse text writes', () => {
  const tree = new FileTree([{ path: 'img/a.png', type: 'file', binary: true, size: 42 }, { path: 'b.txt', content: 'b' }]);
  assert.equal(tree.isBinary('img/a.png'), true);
  assert.equal(tree.get('img/a.png').content, '');
  assert.deepEqual(new FileTree(tree.toJSON()).get('img/a.png').size, 42);
  assert.throws(() => tree.write('img/a.png', 'x'), TreeError);
  tree.rename('img', 'pics');
  assert.equal(tree.isBinary('pics/a.png'), true);
  tree.createFile('c.pdf', 'ignored', { binary: true, size: 7 });
  assert.deepEqual([tree.get('c.pdf').content, tree.get('c.pdf').size], ['', 7]);
  assert.equal(tree.isBinary('b.txt'), false);
});

test('pptx: relationship targets resolve against the owning part, absolute targets from the root', () => {
  assert.equal(normalizePptxTarget('../media/image1.png'), 'ppt/media/image1.png');
  assert.equal(normalizePptxTarget('./media/x.jpeg', 'ppt/slides'), 'ppt/slides/media/x.jpeg');
  assert.equal(normalizePptxTarget('/ppt/media/image2.png'), 'ppt/media/image2.png');
  assert.equal(normalizePptxTarget('..\\media\\win.png'), 'ppt/media/win.png');
  assert.equal(normalizePptxTarget('../../../../etc/x.png'), 'etc/x.png');
  assert.equal(normalizePptxTarget('../media/a.png', 'ppt/slideLayouts'), 'ppt/media/a.png');
  assert.equal(normalizePptxTarget(''), 'ppt/slides');
});

test('pptx: slides sorted numerically, rels paths, sizes and frames', () => {
  const names = ['ppt/slides/slide10.xml', 'ppt/slides/slide2.xml', 'ppt/slides/_rels/slide1.xml.rels', 'ppt/slides/slide1.xml',
    'ppt/slideLayouts/slideLayout1.xml', 'docProps/app.xml'];
  assert.deepEqual(slideNames(names), ['ppt/slides/slide1.xml', 'ppt/slides/slide2.xml', 'ppt/slides/slide10.xml']);
  assert.equal(relsPathFor('ppt/slides/slide3.xml'), 'ppt/slides/_rels/slide3.xml.rels');
  assert.deepEqual(slideSize(12192000, 6858000), { width: 12192000 / EMU_PER_INCH, height: 7.5 });
  assert.deepEqual(slideSize(null, 'x'), { width: 13.333, height: 7.5 });
  const page = { width: 10, height: 5 };
  assert.deepEqual(frameToPercent({ x: EMU_PER_INCH, y: EMU_PER_INCH, cx: 5 * EMU_PER_INCH, cy: 2.5 * EMU_PER_INCH }, page),
    { left: 10, top: 20, width: 50, height: 50 });
  assert.equal(frameToPercent({ x: 'a', y: 0, cx: 0, cy: 0 }, page), null);
  assert.equal(fontSizePt('2400'), 24);
  assert.equal(fontSizePt('400'), 8);
  assert.equal(fontSizePt(undefined), null);
});

test('preview renderers: one strategy per kind, with its capabilities', async () => {
  const { PREVIEW_RENDERERS, rendererFor } = await import('../views/preview-renderers.js');
  assert.deepEqual(Object.keys(PREVIEW_RENDERERS).sort(), ['audio', 'image', 'pdf', 'pptx', 'video']);
  const capable = (flag) => Object.entries(PREVIEW_RENDERERS).filter(([, r]) => flag(r)).map(([k]) => k).sort();
  assert.deepEqual(capable((r) => r.transformable), ['image', 'pdf', 'pptx', 'video']);
  assert.deepEqual(capable((r) => typeof r.print === 'function'), ['image', 'pdf', 'pptx']);
  assert.deepEqual(rendererFor('pdf').print({ url: 'blob:x' }), { src: 'blob:x' });
  for (const kind of [null, '', 'document', 'constructor', '__proto__']) assert.equal(rendererFor(kind), null, String(kind));
});
