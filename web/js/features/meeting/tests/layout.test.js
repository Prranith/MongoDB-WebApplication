import test from 'node:test';
import assert from 'node:assert/strict';

import { computeLayout, galleryClass, othersPage, choosePresentation, clampPosition, SELF, OTHERS_PAGE_SIZE } from '../model/layout.js';

const peers = (n) => Array.from({ length: n }, (_, i) => `p${i}`);

test('solo: self fills the stage', () => {
  const layout = computeLayout({ peers: [] });
  assert.equal(layout.mode, 'solo');
  assert.deepEqual(layout.stage, { kind: 'tile', id: SELF });
  assert.deepEqual(layout.grid, []);
});

test('gallery: self first; more than nine shows eight and an overflow', () => {
  assert.deepEqual(computeLayout({ peers: peers(3) }).grid, [SELF, 'p0', 'p1', 'p2']);
  const big = computeLayout({ peers: peers(12) });
  assert.equal(big.mode, 'gallery');
  assert.equal(big.grid.length, 8);
  assert.deepEqual(big.overflow, peers(12).slice(7));
  assert.equal(big.grid.length + big.overflow.length, 13);
});

test('spotlight on a peer or on self; an absent pin falls back to gallery', () => {
  const pinned = computeLayout({ peers: peers(3), pinned: 'p1' });
  assert.equal(pinned.mode, 'spotlight');
  assert.deepEqual(pinned.stage, { kind: 'tile', id: 'p1' });
  assert.deepEqual(pinned.grid, [SELF, 'p0', 'p2']);
  assert.deepEqual(computeLayout({ peers: peers(2), pinned: SELF }).grid, ['p0', 'p1']);
  assert.equal(computeLayout({ peers: peers(2), pinned: 'gone' }).mode, 'gallery');
});

test('presentation wins over a pin and floats self', () => {
  const layout = computeLayout({ peers: peers(2), pinned: 'p0', presentation: { kind: 'screen', peerId: 'p1' } });
  assert.equal(layout.mode, 'presentation');
  assert.deepEqual(layout.stage, { kind: 'screen', peerId: 'p1' });
  assert.ok(layout.selfPip);
  assert.deepEqual(layout.grid, ['p0', 'p1']);
});

test('gallery density classes', () => {
  assert.equal(galleryClass(1), 'g1');
  assert.equal(galleryClass(2), 'g2');
  assert.equal(galleryClass(3), 'g4');
  assert.equal(galleryClass(5), 'g6');
  assert.equal(galleryClass(9), 'g9');
});

test('others pages wrap around', () => {
  const ids = peers(OTHERS_PAGE_SIZE + 3);
  assert.deepEqual(othersPage(ids, 0), { ids: ids.slice(0, OTHERS_PAGE_SIZE), page: 0, pages: 2 });
  assert.equal(othersPage(ids, 2).page, 0);
  assert.equal(othersPage(ids, -1).page, 1);
  assert.deepEqual(othersPage([], 0), { ids: [], page: 0, pages: 1 });
});

test('presentation choice: own screen, then remote screen, then followed editor', () => {
  const remote = [{ peerId: 'a', screen: false, editor: true }, { peerId: 'b', screen: true, editor: false }];
  assert.deepEqual(choosePresentation({ screen: true, editor: false }, remote, { following: true }), { kind: 'screen', peerId: SELF });
  assert.deepEqual(choosePresentation({ screen: false }, remote, { following: true }), { kind: 'screen', peerId: 'b' });
  assert.deepEqual(choosePresentation({ screen: false }, [remote[0]], { following: true }), { kind: 'editor', peerId: 'a' });
  assert.equal(choosePresentation({ screen: false }, [remote[0]], { following: false }), null);
});

test('drag positions stay inside the area', () => {
  const area = { width: 800, height: 600 };
  assert.deepEqual(clampPosition({ left: -50, top: 900 }, { width: 200, height: 100 }, area), { left: 4, top: 496 });
});
