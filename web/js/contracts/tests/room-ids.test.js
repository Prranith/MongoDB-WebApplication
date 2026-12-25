import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as api from '../../api/room-ids.js';
import { formatRoomId, inviteUrl, isValidRoomId, normalizeRoomId } from '../room-ids.js';

test('modern numbers drop the ROOM: prefix, spaces, dashes and dots', () => {
  assert.equal(normalizeRoomId(' room:123 4567-8901 '), '12345678901');
  assert.equal(normalizeRoomId('123.4567.8901'), '12345678901');
  assert.equal(normalizeRoomId(null), '');
});

test('legacy ids are upper-cased and keep their dash', () => {
  assert.equal(normalizeRoomId('mng-abc'), 'MNG-ABC');
  assert.equal(normalizeRoomId('ROOM:mtg-abcd'), 'MTG-ABCD');
});

test('validation accepts modern and legacy ids only', () => {
  assert.ok(isValidRoomId('123 4567 8901'));
  assert.ok(isValidRoomId('MNG-ABC'));
  assert.ok(!isValidRoomId('01234567890'));
  assert.ok(!isValidRoomId('1234'));
  assert.ok(!isValidRoomId('MNG-AB'));
});

test('formatting groups modern numbers 3-4-4 and leaves others normalised', () => {
  assert.equal(formatRoomId('12345678901'), '123 4567 8901');
  assert.equal(formatRoomId('mng-abc'), 'MNG-ABC');
  assert.equal(formatRoomId('12 34'), '1234');
});

test('invite links encode the normalised id', () => {
  assert.equal(inviteUrl('123 4567 8901', 'https://x.io'), 'https://x.io/j/12345678901');
  assert.equal(inviteUrl('a/b', 'https://x.io'), 'https://x.io/j/A%2FB');
});

test('the API module keeps re-exporting the same helpers', () => {
  assert.equal(api.normalizeRoomId, normalizeRoomId);
  assert.equal(api.isValidRoomId, isValidRoomId);
  assert.equal(api.formatRoomId, formatRoomId);
  assert.equal(api.inviteUrl, inviteUrl);
});
