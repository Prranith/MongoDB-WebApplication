import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatRoomId, inviteUrl, isValidRoomId, normalizeRoomId } from '../../../api/room-ids.js';
import { failureKind, inviteTarget, parseInvite } from '../model/invite.js';

describe('room id helpers (mirror codeleaf/contracts/room_ids.py)', () => {
  it('normalises spaced, dashed, dotted and prefixed numbers', () => {
    assert.equal(normalizeRoomId(' 123 4567 8901 '), '12345678901');
    assert.equal(normalizeRoomId('123-4567-8901'), '12345678901');
    assert.equal(normalizeRoomId('123.4567.8901'), '12345678901');
    assert.equal(normalizeRoomId('room:12345678901'), '12345678901');
    assert.equal(normalizeRoomId(null), '');
  });

  it('keeps legacy ids, upper-cased, with their dash', () => {
    assert.equal(normalizeRoomId('mtg-ab12cd'), 'MTG-AB12CD');
    assert.equal(normalizeRoomId('MNG-4X9'), 'MNG-4X9');
    assert.ok(isValidRoomId('mng-4x9'));
    assert.ok(isValidRoomId('MTG-1A2B3C4D'));
  });

  it('validates 11 digits without a leading zero', () => {
    assert.ok(isValidRoomId('123 4567 8901'));
    assert.ok(!isValidRoomId('023 4567 8901'));
    assert.ok(!isValidRoomId('1234567890'));
    assert.ok(!isValidRoomId('MTG-AB'));
    assert.ok(!isValidRoomId('hello'));
  });

  it('formats and builds invite links', () => {
    assert.equal(formatRoomId('12345678901'), '123 4567 8901');
    assert.equal(formatRoomId('mtg-ab12'), 'MTG-AB12');
    assert.equal(inviteUrl('123 4567 8901', 'https://x.test'), 'https://x.test/j/12345678901');
  });
});

describe('invites', () => {
  it('parses the URL segment', () => {
    assert.deepEqual(parseInvite('123 4567 8901'), { roomId: '12345678901', display: '123 4567 8901', valid: true });
    assert.equal(parseInvite('nope').valid, false);
  });

  it('targets the exam or meeting page, or nothing', () => {
    assert.equal(inviteTarget({ roomId: '12345678901', kind: 'exam' }), '/exams/12345678901');
    assert.equal(inviteTarget({ roomId: 'MTG-AB12', kind: 'meeting' }), '/meetings/MTG-AB12');
    assert.equal(inviteTarget({ roomId: '12345678901', kind: null }), null);
    assert.equal(inviteTarget({ roomId: '12345678901', kind: 'other' }), null);
    assert.equal(inviteTarget(null), null);
  });

  it('classifies lookup failures', () => {
    assert.equal(failureKind({ status: 422 }), 'invalid');
    assert.equal(failureKind({ status: 0 }), 'offline');
    assert.equal(failureKind({ status: 503 }), 'error');
    assert.equal(failureKind(undefined), 'error');
  });
});
