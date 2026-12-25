import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_TZ_LABEL, browserZone, withZone } from '../time-zone.js';

test('browserZone reports the offset east of UTC and a short label', () => {
  const when = new Date('2026-06-01T12:00:00Z');
  const zone = browserZone(when);
  assert.equal(zone.tzOffsetMinutes, -when.getTimezoneOffset());
  assert.equal(typeof zone.tzLabel, 'string');
  assert.ok(zone.tzLabel.length <= MAX_TZ_LABEL);
});

test('caller values win over the browser zone', () => {
  const body = withZone({ kind: 'details', tzOffsetMinutes: 330, tzLabel: 'IST' });
  assert.deepEqual(body, { kind: 'details', tzOffsetMinutes: 330, tzLabel: 'IST' });
});

test('missing values fall back to the browser zone at the given time', () => {
  const at = new Date('2026-01-15T09:00:00Z');
  const zone = browserZone(at);
  const body = withZone({ overrideSchedule: true, tzOffsetMinutes: undefined, tzLabel: null }, at);
  assert.deepEqual(body, { overrideSchedule: true, ...zone });
  assert.deepEqual(withZone(undefined, at), zone);
});

test('the label is always cut to what the server keeps', () => {
  assert.equal(withZone({ tzLabel: 'Coordinated Universal Time' }).tzLabel, 'Coordinated ');
  assert.equal(withZone({ tzLabel: 'Coordinated Universal Time' }).tzLabel.length, MAX_TZ_LABEL);
});
