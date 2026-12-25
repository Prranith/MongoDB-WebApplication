import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Series, sparkPath } from '../charts.js';
import {
  DASH, ago, bytes, dash, dur, fraction, httpTone, humanize, ms, num, parseSubject, perMinute, shortId, toDate, tone,
  windowLabel,
} from '../format.js';
import { changedFields, checkInt, isCustomRule, ruleChanges } from '../forms.js';
import { parsePath, pathFor, sectionOfKind } from '../routes.js';

test('num, ms, bytes, dur format and dash missing values', () => {
  assert.equal(num(1234.567, 1), '1,234.6');
  assert.equal(num(null), DASH);
  assert.equal(num('abc'), DASH);
  assert.equal(ms(4.25), '4.3 ms');
  assert.equal(ms(830), '830 ms');
  assert.equal(ms(2400), '2.4 s');
  assert.equal(ms(undefined), DASH);
  assert.equal(bytes(1536), '1.5 KB');
  assert.equal(bytes(0), '0 B');
  assert.equal(dur(45), '45s');
  assert.equal(dur(200), '3m 20s');
  assert.equal(dur(7500), '2h 5m');
  assert.equal(dash(''), DASH);
  assert.equal(dash(0), 0);
});

test('toDate accepts ISO (with or without zone) and epoch values', () => {
  assert.equal(toDate('2026-01-01T00:00:00Z').toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(toDate('2026-01-01T00:00:00').toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(toDate(1767225600).toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(toDate(1767225600000).toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(toDate('nope'), null);
  assert.equal(toDate(null), null);
});

test('ago is relative to now, past and future', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  assert.equal(ago('2026-01-01T11:59:30Z', now), '30s ago');
  assert.equal(ago('2026-01-01T11:55:00Z', now), '5m ago');
  assert.equal(ago('2026-01-01T09:00:00Z', now), '3h ago');
  assert.equal(ago('2025-12-30T12:00:00Z', now), '2d ago');
  assert.equal(ago('2026-01-01T12:10:00Z', now), 'in 10m');
  assert.equal(ago(null, now), DASH);
});

test('tones, subjects and small helpers', () => {
  assert.equal(tone('LIVE'), 'good');
  assert.equal(tone('failed'), 'bad');
  assert.equal(tone('whatever'), '');
  assert.equal(httpTone(503), 'bad');
  assert.equal(httpTone(429), 'warn');
  assert.equal(httpTone(200), 'good');
  assert.deepEqual(parseSubject('user:abc'), { kind: 'user', id: 'abc' });
  assert.deepEqual(parseSubject('ip:::1'), { kind: 'ip', id: '::1' });
  assert.deepEqual(parseSubject('plain'), { kind: '', id: 'plain' });
  assert.equal(perMinute(5), 12);
  assert.equal(perMinute(0), 0);
  assert.equal(fraction(3, 4), 0.75);
  assert.equal(fraction(9, 4), 1);
  assert.equal(fraction(1, 0), 0);
  assert.equal(shortId('abcdefghijklmnop', 4), 'abcd\u2026');
  assert.equal(humanize('super_admin'), 'Super admin');
  assert.equal(windowLabel(900), '15 min');
  assert.equal(windowLabel(86400), '24 h');
});

test('routes: parse and build console paths', () => {
  assert.deepEqual(parsePath('/admin'), { section: 'overview', record: null });
  assert.deepEqual(parsePath('/admin/'), { section: 'overview', record: null });
  assert.deepEqual(parsePath('/admin/rate-limits'), { section: 'rate-limits', record: null });
  assert.deepEqual(parsePath('/admin/users/a%2Fb'), { section: 'users', record: { kind: 'user', id: 'a/b' } });
  assert.deepEqual(parsePath('/admin/queue/x'), { section: 'queue', record: null });
  assert.deepEqual(parsePath('/admin/nope'), { section: 'overview', record: null });
  assert.equal(pathFor('overview'), '/admin');
  assert.equal(pathFor('jobs', 'j 1'), '/admin/jobs/j%201');
  assert.equal(pathFor('audit', 'x'), '/admin/audit');
  assert.equal(pathFor('bogus'), '/admin');
  assert.equal(sectionOfKind('meeting'), 'meetings');
  assert.equal(sectionOfKind('nope'), null);
});

test('forms: only changed fields are sent, inputs are validated', () => {
  assert.deepEqual(changedFields({ slots: 8, enabled: true }, { slots: 8, enabled: false }), { enabled: false });
  assert.deepEqual(changedFields({ slots: 8 }, { slots: 8 }), {});
  assert.equal(checkInt('Slots', 3.5, { min: 1, max: 200 }), 'Slots must be a whole number');
  assert.equal(checkInt('Slots', 0, { min: 1, max: 200 }), 'Slots must be at least 1');
  assert.equal(checkInt('Slots', 201, { min: 1, max: 200 }), 'Slots must be at most 200');
  assert.equal(checkInt('Slots', 10, { min: 1, max: 200 }), '');

  const current = { 'a.run': { burst: 5, every: 6 }, 'b.query': { burst: 8, every: 4 } };
  const { changes, errors } = ruleChanges(current, {
    'a.run': { burst: 5, every: 6 }, 'b.query': { burst: 10, every: 4 },
  });
  assert.deepEqual(changes, { 'b.query': { burst: 10, every: 4 } });
  assert.deepEqual(errors, []);
  const bad = ruleChanges(current, { 'a.run': { burst: 0, every: 6 }, 'b.query': { burst: 8, every: 0.1 } });
  assert.equal(bad.errors.length, 2);
  assert.deepEqual(bad.changes, {});
  assert.equal(isCustomRule({ burst: 5, every: 6 }, { burst: 5, every: 6 }), false);
  assert.equal(isCustomRule({ burst: 5, every: 3 }, { burst: 5, every: 6 }), true);
});

test('charts: bounded series and sparkline paths', () => {
  const series = new Series(3);
  [1, null, 2, 3, 4].forEach((v) => series.push(v));
  assert.deepEqual(series.values, [2, 3, 4]);
  assert.deepEqual(sparkPath([5], 100, 10), { line: '', area: '', max: 5 });
  const { line, area, max } = sparkPath([0, 10], 100, 10);
  assert.equal(max, 10);
  assert.equal(line, 'M0,9L100,1');
  assert.ok(area.startsWith(line) && area.endsWith('Z'));
});
