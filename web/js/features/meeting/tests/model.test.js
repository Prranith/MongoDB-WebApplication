import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeRoomId, isValidRoomId, displayRoomId, formatRoomIdInput, inviteUrl, roomIdFromText } from '../model/room-id.js';
import { initials, formatElapsed, participantCountLabel, cleanName } from '../model/format.js';
import { canRemove, canEndForEveryone, hostChangeNotice, roleLabel, trustedHostMessage } from '../model/host-rules.js';

test('room ids normalise like the server', () => {
  assert.equal(normalizeRoomId(' 123 4567-8901 '), '12345678901');
  assert.equal(normalizeRoomId('room:123.4567.8901'), '12345678901');
  assert.equal(normalizeRoomId('mng-abc1'), 'MNG-ABC1');
  assert.equal(normalizeRoomId(null), '');
});

test('room id validity', () => {
  assert.ok(isValidRoomId('12345678901'));
  assert.ok(isValidRoomId('MTG-ABCD'));
  assert.ok(!isValidRoomId('02345678901'), 'no leading zero');
  assert.ok(!isValidRoomId('1234567890'), 'too short');
  assert.ok(!isValidRoomId(''));
});

test('room id display and typing format', () => {
  assert.equal(displayRoomId('12345678901'), '123 4567 8901');
  assert.equal(displayRoomId('MNG-ABC'), 'MNG-ABC');
  assert.equal(formatRoomIdInput('1234'), '123 4');
  assert.equal(formatRoomIdInput('123456789012345'), '123 4567 8901');
  assert.equal(formatRoomIdInput('12a'), '12A');
  assert.equal(inviteUrl('123 4567 8901', 'https://x.test'), 'https://x.test/j/12345678901');
  assert.equal(roomIdFromText('https://x.test/j/12345678901?x=1'), '12345678901');
  assert.equal(roomIdFromText(' 123-4567-8901 '), '12345678901');
  assert.equal(roomIdFromText(''), '');
});

test('initials and labels', () => {
  assert.equal(initials('Ada Lovelace'), 'AL');
  assert.equal(initials('grace'), 'G');
  assert.equal(initials('  '), '?');
  assert.equal(initials('mary-jane watson'), 'MW');
  assert.equal(initials('(Guest) Bob!'), 'GB');
  assert.equal(participantCountLabel(1), '1 participant');
  assert.equal(participantCountLabel(3), '3 participants');
  assert.equal(cleanName('  a   b  '), 'a b');
  assert.equal(cleanName('x'.repeat(80)).length, 60);
});

test('elapsed time', () => {
  assert.equal(formatElapsed(0), '00:00');
  assert.equal(formatElapsed(249_000), '04:09');
  assert.equal(formatElapsed(3_723_000), '1:02:03');
  assert.equal(formatElapsed(-5), '00:00');
});

test('host rules', () => {
  const host = { isHost: true, peerId: 'p1' };
  assert.ok(canRemove(host, 'p2'));
  assert.ok(!canRemove(host, 'p1'), 'host cannot remove self');
  assert.ok(!canRemove({ isHost: false, peerId: 'p3' }, 'p2'));
  assert.ok(canEndForEveryone(host));
  assert.ok(!canEndForEveryone({ isHost: false }));
  assert.equal(hostChangeNotice(false, true), 'You are now the meeting host');
  assert.equal(hostChangeNotice(true, true), null);
  assert.match(hostChangeNotice(true, false), /moved/);
  assert.equal(roleLabel({ isHost: true, isCreator: true }), 'Organizer · Host');
  assert.equal(roleLabel({ isHost: false, isCreator: false }), 'Participant');
  assert.ok(trustedHostMessage('h', 'h'));
  assert.ok(!trustedHostMessage('x', 'h'));
  assert.ok(!trustedHostMessage('', ''));
});
