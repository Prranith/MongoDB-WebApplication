import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HttpClient } from '../../../js/core/http.js';
import { AdminApi, mediaUrl } from '../api.js';
import { timelineChart } from '../charts.js';
import { DASH } from '../format.js';
import { EXAM_STATUSES, mediaKind, questionTitles } from '../model/exams.js';
import { drainMessage } from '../model/jobs.js';
import { MEETING_STATUSES, eventText } from '../model/meetings.js';
import { initials, lastActivity, presence, providerLabel, safeAvatar } from '../model/people.js';
import { cpuLabel, hostMemoryLabel, instanceTotals, loadLabel, memoryLabel } from '../model/process.js';
import { failureCallers } from '../model/requests.js';
import { bucketLabel, seriesPath, seriesStats, timelineValues } from '../model/series.js';
import { lazyTabs } from '../ui.js';
import { auditTab, mediaTab, questionsTab } from '../views/exam-tabs.js';
import { instancesTable, processCard } from '../widgets/instances.js';
import { avatar } from '../widgets/people.js';

const POINTS = [
  { t: '2026-01-01T10:00:00Z', requests: 4, failures: 1, avgMs: 12.5 },
  { t: '2026-01-01T10:01:00Z', requests: 0, failures: 0, avgMs: null },
  { t: '2026-01-01T10:02:00Z', requests: 6, failures: 0, avgMs: 20 },
];

test('timeline values keep gaps and the path breaks at them', () => {
  assert.deepEqual(timelineValues(POINTS, 'requests'), [4, 0, 6]);
  const latency = timelineValues(POINTS, 'avgMs');
  assert.deepEqual(latency, [12.5, null, 20]);
  const { line, area, max } = seriesPath(latency, 300, 64);
  assert.equal(max, 20);
  assert.equal((line.match(/M/g) ?? []).length, 2, 'a new segment starts after the gap');
  assert.ok(area.startsWith('M0,64') && area.endsWith('Z'));
  assert.deepEqual(seriesStats(latency), { latest: 20, peak: 20, total: 32.5, points: 3 });
  assert.deepEqual(seriesStats([]), { latest: null, peak: 0, total: 0, points: 0 });
  assert.equal(timelineValues(undefined, 'x').length, 0);
});

test('timelineChart renders totals, a tooltip per bucket and the window edges', () => {
  const markup = String(timelineChart(POINTS, { key: 'requests', label: 'requests', format: String }));
  assert.match(markup, /class="spark-value">10/);
  assert.equal((markup.match(/<rect class="spark-hit"/g) ?? []).length, 3);
  assert.match(markup, /<title>[^<]*: 6 requests<\/title>/);
  assert.match(markup, /peak 6/);
  const empty = String(timelineChart([], { key: 'requests', label: 'requests' }));
  assert.match(empty, /No data in this window/);
  const latest = String(timelineChart(POINTS, { key: 'avgMs', label: 'avg', summary: 'latest' }));
  assert.match(latest, /20\s*<span class="muted small">latest/);
});

test('bucket labels switch to dates for long buckets', () => {
  assert.match(bucketLabel('2026-01-01T10:00:00Z', 60), /\d/);
  assert.notEqual(bucketLabel('2026-01-01T10:00:00Z', 10800), bucketLabel('2026-01-01T10:00:00Z', 60));
  assert.equal(bucketLabel(null), '');
});

test('failure callers name users, mark anonymous callers and keep the last error', () => {
  const rows = failureCallers({
    byCaller: [
      { subject: 'user:abc', userId: 'abc', user: { name: 'Ada', email: 'ada@x.io' }, count: 3, serverErrors: 1,
        clientErrors: 2, last: '2026-01-01T00:00:00Z', lastError: 'INTERNAL: boom' },
      { subject: 'ip:1.2.3.4', count: 1, clientErrors: 1, lastError: 'NOT_FOUND: nope' },
      { subject: 'user:zzz', count: 1 },
    ],
  });
  assert.deepEqual(rows.map((r) => [r.label, r.userId, r.sub]), [
    ['Ada', 'abc', 'ada@x.io'], ['anonymous \u00b7 1.2.3.4', null, ''], ['user:zzz', 'zzz', ''],
  ]);
  assert.equal(rows[0].lastError, 'INTERNAL: boom');
  assert.equal(rows[1].serverErrors, 0);
  assert.deepEqual(failureCallers(null), []);
});

test('user presentation: initials, avatars, providers, presence and last activity', () => {
  assert.equal(initials('Ada Lovelace'), 'AL');
  assert.equal(initials('', 'bob@x.io'), 'B');
  assert.equal(initials('', ''), '?');
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(safeAvatar(png), png);
  assert.equal(safeAvatar('javascript:alert(1)'), '');
  assert.equal(safeAvatar('https://evil.example/x.png'), '');
  assert.equal(safeAvatar('data:image/svg+xml;base64,AAAA'), '', 'svg can carry script');
  assert.match(String(avatar({ avatar: png })), /<img class="avatar" src="data:image\/png/);
  assert.match(String(avatar({ name: 'Ada L', avatar: 'javascript:x' })), /<span class="avatar"[^>]*>AL<\/span>/);
  assert.equal(providerLabel(['password', 'google']), 'Password + Google');
  assert.equal(providerLabel([]), DASH);
  assert.deepEqual(presence({ online: true }), { online: true, label: 'online', tone: 'good' });
  assert.equal(presence({ online: true, status: 'suspended' }).label, 'suspended');
  assert.equal(presence({}).label, 'offline');
  assert.equal(lastActivity({ lastSeenAt: '2026-01-01T00:00:00Z', lastRequestAt: '2026-01-02T00:00:00' }).toISOString(),
    '2026-01-02T00:00:00.000Z');
  assert.equal(lastActivity({}), null);
});

const PROCESS = {
  instance: 'abc123', region: 'iad1', pid: 42, cpuPercent: 12.345, cpuCount: 4, rssBytes: 150 * 1024 * 1024,
  rssSource: 'current', memoryLimitMb: 1024, memoryTotalBytes: 16 * 1024 ** 3, memoryAvailableBytes: 4 * 1024 ** 3,
  loadAverage: null, uptimeSeconds: 7500, requestsServed: 10, failuresServed: 2, avgMs: 5,
};

test('process labels degrade gracefully when a platform omits numbers', () => {
  assert.equal(cpuLabel(PROCESS), '12.3% \u00b7 4 cores');
  assert.equal(cpuLabel({}), DASH);
  assert.equal(memoryLabel(PROCESS), '150 MB of 1,024 MB');
  assert.match(memoryLabel({ rssBytes: 1024, rssSource: 'peak' }), /\(peak\)$/);
  assert.equal(memoryLabel({ rssBytes: null }), DASH);
  assert.match(hostMemoryLabel(PROCESS), /free of/);
  assert.equal(hostMemoryLabel({}), DASH);
  assert.equal(loadLabel({ loadAverage: [0.5, 0.25, 0] }), '0.50 / 0.25 / 0.00');
  assert.equal(loadLabel(PROCESS), DASH, 'no load average on Windows');
  const totals = instanceTotals([PROCESS, { ...PROCESS, requestsServed: 5, failuresServed: 0, uptimeSeconds: 9 }]);
  assert.deepEqual([totals.count, totals.requests, totals.failures, totals.oldestUptime], [2, 15, 2, 7500]);
  assert.match(String(processCard(PROCESS)), /12\.3%/);
  assert.match(String(processCard(null)), /not available/);
  const table = String(instancesTable([{ ...PROCESS, current: true, instance: '<b>x</b>' }]));
  assert.match(table, /this one/);
  assert.doesNotMatch(table, /<b>x<\/b>/, 'instance ids are escaped');
});

test('meeting events, media kinds, drain toast and filters', () => {
  assert.equal(eventText({ kind: 'chat', payload: { text: 'hi', to: 'p2' } }), 'to p2: hi');
  assert.equal(eventText({ kind: 'reaction', payload: { emoji: '+1' } }), '+1');
  assert.equal(eventText({ kind: 'participant', payload: { action: 'joined' } }), 'joined');
  assert.equal(eventText({ kind: 'other', payload: {} }), '');
  assert.equal(eventText({ kind: 'other', payload: { a: 1 } }), '{"a":1}');
  assert.equal(mediaKind('image/png'), 'image');
  assert.equal(mediaKind('video/mp4'), 'video');
  assert.equal(mediaKind('application/pdf'), 'file');
  assert.equal(drainMessage({ ran: 2, queuedAfter: 3 }), 'Ran 2 waiting jobs; 3 still waiting');
  assert.equal(drainMessage({ ran: 1 }), 'Ran 1 waiting job');
  assert.equal(drainMessage({ ran: 0, queuedAfter: 0 }), 'No job could start right now; 0 still waiting');
  assert.equal(EXAM_STATUSES[0][0], 'live,waiting');
  assert.equal(MEETING_STATUSES[0][0], 'open');
});

const PAPER = {
  paperVersion: 3,
  questions: [
    { id: 'q1', type: 'mcq', title: 'Pick one', text: 'Which?', marks: 2,
      mcq: { options: ['a', '<script>'], correctOptions: [1], multiSelect: false },
      media: [{ id: 'm1', url: '/api/v1/admin/media/m1', mimeType: 'image/png', name: 'fig.png', size: 10 }] },
    { id: 'q2', type: 'coding', title: 'Sum', marks: 5,
      coding: { allowedLanguages: ['python'], testCases: [{ input: '1 2', expectedOutput: '3', isSample: true }] } },
  ],
  datasets: [],
  paperAudit: [{ paperVersion: 3, at: '2026-01-01T00:00:00Z', by: 'm@x.io', questionCount: 2,
    changedQuestionIds: ['q2'], removedQuestionIds: ['gone'] }],
};

test('exam tabs render questions with answers, media usage and the paper audit', () => {
  const questions = String(questionsTab(PAPER));
  assert.match(questions, /Paper version 3/);
  assert.match(questions, /&lt;script&gt;/);
  assert.match(questions, /pill-good[^>]*>correct/);
  assert.match(questions, /<img src="\/api\/v1\/admin\/media\/m1"/);
  assert.match(questions, /1 sample/);
  const media = String(mediaTab({ items: [{ id: 'm1', name: 'fig.png', mimeType: 'image/png', size: 10,
    url: '/api/v1/admin/media/m1', questions: [{ id: 'q1', title: 'Pick one' }] }], missing: ['m9'] }));
  assert.match(media, /Used by Pick one/);
  assert.match(media, /m9/);
  const audit = String(auditTab(PAPER));
  assert.match(audit, /Sum/);
  assert.match(audit, /gone/);
  assert.deepEqual(questionTitles(PAPER), { q1: 'Pick one', q2: 'Sum' });
});

test('lazyTabs loads a tab once and renders it when it is still active', async () => {
  let loads = 0;
  const mounted = [];
  const body = { set innerHTML(value) { mounted.push(value); } };
  const root = {
    querySelector: (selector) => (selector === '.tab-body' ? body : { dataset: { tab: 'paper' } }),
  };
  const render = lazyTabs(root, {
    paper: { load: async () => { loads += 1; return { n: 7 }; }, render: (d) => `n=${d.n}` },
    plain: { render: () => 'plain' },
  });
  assert.match(String(render('paper')), /Loading/);
  assert.match(String(render('paper')), /Loading/);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(loads, 1, 'a second visit while loading does not fetch again');
  assert.deepEqual(mounted.map(String), ['n=7']);
  assert.equal(render('paper'), 'n=7');
  assert.equal(render('plain'), 'plain');
});

test('insight API calls hit the admin endpoints', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(`${init.method} ${url}`);
    return new Response(JSON.stringify({ items: [], ran: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const api = new AdminApi({ http: new HttpClient({ fetchImpl }) });
  await api.requestSummary({ window: 3600 });
  await api.requestFailures({ hours: 24 });
  await api.instances();
  await api.exams({ status: 'live,waiting' });
  await api.examPaper('123');
  await api.examMedia('123');
  await api.examJobs('123', { limit: 50 });
  await api.meetings({ status: 'open' });
  await api.drainQueue();
  assert.deepEqual(calls, [
    'GET /api/v1/admin/requests/summary?window=3600',
    'GET /api/v1/admin/requests/failures?hours=24',
    'GET /api/v1/admin/instances',
    'GET /api/v1/admin/exams?status=live%2Cwaiting',
    'GET /api/v1/admin/exams/123/paper',
    'GET /api/v1/admin/exams/123/media',
    'GET /api/v1/admin/exams/123/jobs?limit=50',
    'GET /api/v1/admin/meetings?status=open',
    'POST /api/v1/admin/queue/drain',
  ]);
  assert.equal(mediaUrl('a/b'), '/api/v1/admin/media/a%2Fb');
});
