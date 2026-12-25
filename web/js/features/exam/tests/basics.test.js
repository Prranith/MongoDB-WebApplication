import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatRoomId, inviteUrl, isValidRoomId, normalizeRoomId } from '../../../api/room-ids.js';
import { formatTypedRoomId } from '../model/room-id.js';
import { Deadline, ServerClock, countdownSegments, formatClock, formatCountdown, timeAgo, timeTone } from '../model/time.js';
import { csvToDocuments, datasetName, parseCsvRows, parseDatasetFile, typedValue } from '../model/csv.js';
import { lockedFieldsMessage, settingsPatch, settingsSummary, studentRules } from '../model/settings.js';

test('room ids normalise, validate and format', () => {
  assert.equal(normalizeRoomId(' 123 4567-8901 '), '12345678901');
  assert.equal(normalizeRoomId('room:123.4567.8901'), '12345678901');
  assert.ok(isValidRoomId('123 4567 8901'));
  assert.ok(!isValidRoomId('023 4567 8901'));
  assert.ok(!isValidRoomId('1234'));
  assert.equal(formatRoomId('12345678901'), '123 4567 8901');
  assert.equal(formatTypedRoomId('12345'), '123 45');
  assert.equal(inviteUrl('123 4567 8901', 'https://x.org'), 'https://x.org/j/12345678901');
});

test('clock formats', () => {
  assert.equal(formatClock(65), '01:05');
  assert.equal(formatClock(3665), '1:01:05');
  assert.equal(formatClock(-3), '00:00');
  assert.equal(formatCountdown(90061000), '1d 01:01:01');
  assert.equal(formatCountdown(65000), '01:05');
  assert.deepEqual(countdownSegments(3_600_000).map(([v]) => v), ['01', '00', '00']);
  assert.equal(timeAgo('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:05:00Z')), '5m ago');
  assert.equal(timeAgo(null), '');
  assert.equal(timeTone(30), 'critical');
  assert.equal(timeTone(200), 'warning');
  assert.equal(timeTone(null), 'ok');
});

test('server clock and deadline', () => {
  let now = 1_000_000;
  const clock = new ServerClock(() => now);
  clock.sync(new Date(now + 5000).toISOString());
  assert.equal(clock.now(), now + 5000);
  assert.equal(clock.until(new Date(now + 15000).toISOString()), 10000);
  const deadline = new Deadline(() => now);
  assert.equal(deadline.secondsLeft(), null);
  deadline.set(10);
  now += 4000;
  assert.equal(deadline.secondsLeft(), 6);
  now += 10000;
  assert.equal(deadline.secondsLeft(), 0);
  deadline.set(null);
  assert.equal(deadline.active, false);
});

test('csv handles quotes, commas and types', () => {
  const rows = parseCsvRows('a,b\n"x, y","say ""hi"""\r\n1,2\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'say "hi"'], ['1', '2']]);
  assert.deepEqual(csvToDocuments('name,age,ok,zip\nAnn,31,true,007\n'), [{ name: 'Ann', age: 31, ok: true, zip: '007' }]);
  assert.equal(typedValue(' 2.5 '), 2.5);
  assert.deepEqual(parseDatasetFile('d.json', '{"a":1}'), [{ a: 1 }]);
  assert.equal(datasetName('users.csv'), 'users');
});

test('settings patch validates and limits live edits', () => {
  const form = { timed: true, durationMinutes: '90', fullscreenRequired: true, blockCopyPaste: false,
    maxFullscreenExits: '3', maxCopyPasteAttempts: '4', revealHiddenFailures: true };
  assert.deepEqual(settingsPatch(form).patch, { timed: true, durationMinutes: 90, fullscreenRequired: true, blockCopyPaste: false,
    maxFullscreenExits: 3, maxCopyPasteAttempts: 4, revealHiddenFailures: true });
  assert.deepEqual(Object.keys(settingsPatch(form, { live: true }).patch), ['maxFullscreenExits', 'maxCopyPasteAttempts', 'revealHiddenFailures']);
  assert.match(settingsPatch({ ...form, durationMinutes: '0' }).error, /time limit/i);
  assert.match(settingsPatch({ ...form, maxFullscreenExits: '2.5' }).error, /fullscreen/i);
  assert.match(lockedFieldsMessage({ message: 'Locked', details: { fields: ['timed'] } }), /time limit/);
  assert.equal(studentRules({ timed: true, durationMinutes: 45 })[0], 'You have 45 minutes, counted from the start time.');
  assert.equal(settingsSummary({}), 'manual · untimed · proctoring off');
});
