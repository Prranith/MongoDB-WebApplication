import test from 'node:test';
import assert from 'node:assert/strict';

import {
  mergeRoster, applyPresence, patchParticipant, removeParticipant, orderedPeers, filterByName, findPresenter,
  newParticipant, MISSING_POLLS_TO_DROP,
} from '../model/participants.js';

const server = (...names) => names.map((name, i) => ({ peerId: `p${i}`, name, isHost: i === 0, isCreator: i === 0 }));

test('mergeRoster adds new peers and skips me', () => {
  const { participants, joined, left } = mergeRoster({}, server('Me', 'Ada', 'Bob'), 'p0');
  assert.deepEqual(Object.keys(participants).sort(), ['p1', 'p2']);
  assert.equal(joined.length, 2);
  assert.equal(left.length, 0);
  assert.equal(participants.p1.name, 'Ada');
  assert.equal(participants.p1.order, 1);
});

test('mergeRoster keeps presence fields and updates host', () => {
  let state = mergeRoster({}, server('Me', 'Ada'), 'p0').participants;
  state = applyPresence(state, 'p1', { mic: false, cam: true, hand: true });
  const list = [{ peerId: 'p0', name: 'Me' }, { peerId: 'p1', name: 'Ada L', isHost: true }];
  const { participants } = mergeRoster(state, list, 'p0');
  assert.equal(participants.p1.mic, false);
  assert.equal(participants.p1.cam, true);
  assert.equal(participants.p1.isHost, true);
  assert.equal(participants.p1.name, 'Ada L');
});

test('a peer missing from the roster is dropped only after repeated polls', () => {
  let state = mergeRoster({}, server('Me', 'Ada'), 'p0').participants;
  let result = mergeRoster(state, server('Me'), 'p0');
  if (MISSING_POLLS_TO_DROP > 1) {
    assert.ok(result.participants.p1, 'kept after one miss');
    result = mergeRoster(result.participants, server('Me'), 'p0');
  }
  assert.equal(result.participants.p1, undefined);
  assert.equal(result.left[0].peerId, 'p1');

  state = patchParticipant(mergeRoster({}, server('Me', 'Ada'), 'p0').participants, 'p1', { connected: true });
  result = mergeRoster(mergeRoster(state, server('Me'), 'p0').participants, server('Me'), 'p0');
  assert.equal(result.participants.p1, undefined, 'the server roster wins over an open link');
});

test('applyPresence validates fields', () => {
  const state = applyPresence({}, 'x', { name: '  Zed  ', mic: 'yes', cam: true });
  assert.equal(state.x.name, 'Zed');
  assert.equal(state.x.mic, true, 'non-boolean ignored, default kept');
  assert.equal(state.x.cam, true);
});

test('remove, order, filter, presenter', () => {
  let state = { a: newParticipant('a', { name: 'Zoe', order: 2 }), b: newParticipant('b', { name: 'Al', order: 1, screen: true }) };
  assert.deepEqual(orderedPeers(state).map((p) => p.peerId), ['b', 'a']);
  assert.deepEqual(filterByName(orderedPeers(state), 'zo').map((p) => p.peerId), ['a']);
  assert.equal(findPresenter(state, 'screen').peerId, 'b');
  assert.equal(findPresenter(state, 'editor'), null);
  state = removeParticipant(state, 'b');
  assert.deepEqual(Object.keys(state), ['a']);
  assert.equal(removeParticipant(state, 'zz'), state);
});
