import test from 'node:test';
import assert from 'node:assert/strict';

import { ChatLog, entryFromEvent, audienceLabel, recipientOptions, validateDraft, CHAT_TEXT_MAX } from '../model/chat.js';
import { parseMessage, presenceMessage, activityMessage, editorMessage, MSG } from '../model/protocol.js';
import { SnapshotEncoder, parseWireSnapshot, applySnapshot, hashText, describeSnapshot, MAX_SHARED_CHARS } from '../model/editor-share.js';

const event = (over = {}) => ({
  id: '1700000000000-abcdef12', type: 'chat', peerId: 'p1', senderName: 'Ada', createdAt: '2026-01-01T00:00:00Z',
  payload: { text: 'hi' }, ...over,
});

test('chat log de-duplicates by id and keeps system lines', () => {
  const log = new ChatLog();
  const entry = entryFromEvent(event(), 'me', () => 'X');
  assert.ok(log.add(entry));
  assert.ok(!log.add({ ...entry }), 'same event from the poll is ignored');
  log.system('Ada joined');
  assert.equal(log.entries.length, 2);
  assert.equal(log.entries[1].kind, 'system');
});

test('chat entries: mine, private labels', () => {
  const mine = entryFromEvent(event({ peerId: 'me', payload: { text: 'psst', targetPeerId: 'p2' } }), 'me', () => 'Bob');
  assert.ok(mine.mine);
  assert.equal(audienceLabel(mine), 'Private · to Bob');
  const toMe = entryFromEvent(event({ payload: { text: 'yo', targetPeerId: 'me' } }), 'me', () => '');
  assert.equal(audienceLabel(toMe), 'Private · to you');
  assert.equal(audienceLabel(entryFromEvent(event(), 'me', () => '')), 'Everyone');
  assert.equal(entryFromEvent(event({ payload: { text: '  ' } }), 'me', () => ''), null);
});

test('recipients and draft validation', () => {
  assert.deepEqual(recipientOptions([{ peerId: 'b', name: 'Zed' }, { peerId: 'a', name: 'Al' }]).map((o) => o.label), ['Everyone', 'Al', 'Zed']);
  assert.deepEqual(validateDraft('  hi '), { ok: true, text: 'hi' });
  assert.equal(validateDraft('   ').ok, false);
  assert.equal(validateDraft('x'.repeat(CHAT_TEXT_MAX + 1)).ok, false);
});

test('protocol: presence round trip and junk rejected', () => {
  const parsed = parseMessage(presenceMessage({ name: 'Ada', mic: true, cam: 0, hand: true }), 'p1');
  assert.deepEqual(parsed, { t: MSG.PRESENCE, name: 'Ada', mic: true, cam: false, hand: true, screen: false, editor: false });
  assert.equal(parseMessage(null, 'p1'), null);
  assert.equal(parseMessage({ t: 'nope' }, 'p1'), null);
  assert.equal(parseMessage('text', 'p1'), null);
});

test('protocol: relayed events must belong to the sender', () => {
  assert.ok(parseMessage(activityMessage(event()), 'p1'));
  assert.equal(parseMessage(activityMessage(event()), 'p2'), null, 'spoofed sender');
  assert.equal(parseMessage(activityMessage(event({ id: 'bad' })), 'p1'), null);
  assert.equal(parseMessage(activityMessage(event({ type: 'admin' })), 'p1'), null);
});

test('protocol: editor messages', () => {
  assert.deepEqual(parseMessage(editorMessage('stop'), 'p'), { t: MSG.EDITOR, op: 'stop', snapshot: null });
  assert.equal(parseMessage(editorMessage('snapshot'), 'p'), null, 'snapshot op needs a snapshot');
  assert.equal(parseMessage({ t: 'editor', op: 'delete' }, 'p'), null);
});

test('snapshot encoder: content only when changed, nothing when identical', () => {
  const encoder = new SnapshotEncoder();
  const base = { fileName: 'a.py', language: 'python', content: 'print(1)', cursor: { line: 0, ch: 3 }, scroll: { top: 0, left: 0 } };
  const first = encoder.encode(base);
  assert.equal(first.content, 'print(1)');
  assert.equal(first.seq, 1);
  assert.equal(encoder.encode(base), null);
  const moved = encoder.encode({ ...base, cursor: { line: 0, ch: 5 } });
  assert.equal(moved.content, undefined, 'cursor move omits content');
  assert.equal(moved.contentHash, first.contentHash);
  assert.equal(encoder.encode(base, { full: true }).content, 'print(1)');
  assert.equal(encoder.encode({ ...base, language: 'klingon', content: 'x' }).language, 'plain');
});

test('snapshot encoder truncates huge files', () => {
  const wire = new SnapshotEncoder().encode({ fileName: 'big', language: 'plain', content: 'x'.repeat(MAX_SHARED_CHARS + 10) });
  assert.equal(wire.content.length, MAX_SHARED_CHARS);
  assert.ok(wire.truncated);
});

test('viewer folds partial snapshots and asks for a full one when needed', () => {
  const encoder = new SnapshotEncoder();
  const base = { fileName: 'a.py', language: 'python', content: 'abc', cursor: { line: 0, ch: 0 }, scroll: {} };
  const full = parseWireSnapshot(encoder.encode(base));
  let { view } = applySnapshot(null, full);
  assert.equal(view.content, 'abc');
  const partial = parseWireSnapshot(encoder.encode({ ...base, cursor: { line: 0, ch: 2 } }));
  ({ view } = applySnapshot(view, partial));
  assert.equal(view.cursor.ch, 2);
  assert.equal(view.content, 'abc');
  const orphan = applySnapshot(null, partial);
  assert.ok(orphan.needsFull);
  const stale = applySnapshot(view, { ...partial, seq: 1 });
  assert.ok(stale.stale);
  assert.equal(hashText('abc'), hashText('abc'));
  assert.notEqual(hashText('abc'), hashText('abd'));
  assert.match(describeSnapshot(view), /^a\.py · python · 1 line$/);
});

test('parseWireSnapshot rejects junk and clamps numbers', () => {
  assert.equal(parseWireSnapshot({}), null);
  const parsed = parseWireSnapshot({ contentHash: 'ab', cursor: { line: -3, ch: 'x' }, scroll: { top: 12.5 }, language: 'python' });
  assert.deepEqual(parsed.cursor, { line: 0, ch: 0 });
  assert.equal(parsed.scroll.top, 12.5);
  assert.equal(parsed.content, undefined);
});

test('protocol: only known message types parse, never inherited keys', () => {
  for (const t of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'nope']) {
    assert.equal(parseMessage({ t }, 'p1'), null, t);
  }
  for (const t of [MSG.EDITOR_REQUEST, MSG.FORCE_LEAVE, MSG.ENDED]) {
    assert.deepEqual(parseMessage({ t, extra: 'dropped' }, 'p1'), { t });
  }
});
