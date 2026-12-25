import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ExamsApi } from '../../../api/exams.js';
import { legacySubmissionTarget } from '../model/legacy.js';
import { detailsKind, mailActions, requestOutcome } from '../model/mail.js';
import { MINE_FILTERS, appendPage, isOffline, mineDetail, notListed, rememberedMine } from '../model/my-exams.js';
import { DEFAULT_RATIO, MAX_RATIO, MIN_RATIO, clampRatio, keyRatio, ratioAt, splitStyle } from '../model/split.js';
import { questionMarkup, splitHandle } from '../views/student/paper-chrome.js';

const str = (fragment) => String(fragment);

function recordingHttp() {
  const calls = [];
  const record = (method) => (path, bodyOrOptions, options) => {
    calls.push({ method, path, body: method === 'GET' ? undefined : bodyOrOptions, options: method === 'GET' ? bodyOrOptions : options });
    return Promise.resolve({});
  };
  return { calls, get: record('GET'), post: record('POST'), put: record('PUT'), patch: record('PATCH'), delete: record('DELETE') };
}

test('exams client lists my exams and requests e-mails', async () => {
  const http = recordingHttp();
  const api = new ExamsApi(http);
  await api.mine({ status: 'live', limit: 10, cursor: 'abc' });
  await api.mine();
  await api.requestEmail('12345678901', 'results');
  const [list, all, mail] = http.calls;
  assert.equal(list.path, '/api/v1/exams');
  assert.deepEqual(list.options.query, { mine: true, status: 'live', limit: 10, cursor: 'abc' });
  assert.equal(all.options.query.status, undefined);
  assert.equal(mail.method, 'POST');
  assert.equal(mail.path, '/api/v1/exams/12345678901/emails');
  assert.equal(mail.body.kind, 'results');
  assert.equal(typeof mail.body.tzOffsetMinutes, 'number');
  assert.ok(mail.body.tzLabel.length <= 12);
});

test('"Your exams" model: details line, offline fallback and paging', () => {
  assert.deepEqual(MINE_FILTERS.map(([value]) => value), ['', 'waiting', 'live', 'ended']);
  const format = { formatWhen: (iso) => `when(${iso})`, timeAgo: (iso) => `ago(${iso})` };
  assert.equal(mineDetail({ status: 'waiting', createdAt: 'c', questionCount: 1 }, format), 'Created ago(c) · 1 question');
  assert.equal(mineDetail({ status: 'waiting', scheduledStartAt: 's', scheduleConfirmed: true, questionCount: 3 }, format),
    'Starts when(s) · 3 questions');
  assert.equal(mineDetail({ status: 'waiting', scheduledStartAt: 's', questionCount: 0 }, format), 'Planned for when(s) · 0 questions');
  assert.equal(mineDetail({ status: 'live', startedAt: 't', questionCount: 2, participantCount: 7 }, format),
    'Started ago(t) · 2 questions · 7 joined');
  assert.equal(mineDetail({ status: 'ended', endedAt: 'e', questionCount: 2 }, format), 'Ended ago(e) · 2 questions · 0 joined');

  const recent = [{ roomId: 'a', role: 'mentor', title: 'A', savedAt: 1 }, { roomId: 'b', role: 'participant', title: 'B', savedAt: 2 }];
  assert.deepEqual(rememberedMine(recent), [{ roomId: 'a', title: 'A', status: null, savedAt: 1, remembered: true }]);
  assert.deepEqual(notListed(recent, [{ roomId: 'a' }]).map((r) => r.roomId), ['b']);
  assert.deepEqual(appendPage([{ roomId: 'a' }], [{ roomId: 'a' }, { roomId: 'c' }]).map((r) => r.roomId), ['a', 'c']);

  assert.equal(isOffline({ status: 0 }), true);
  assert.equal(isOffline({ status: 503 }), true);
  assert.equal(isOffline({ status: 403 }), false);
});

test('e-mail actions: what may be asked and what the mentor is told', () => {
  assert.equal(detailsKind({ status: 'waiting' }), 'details');
  assert.equal(detailsKind({ status: 'waiting', schedule: { startAt: 'x' } }), 'scheduled');
  assert.equal(detailsKind({ status: 'live' }), 'started');
  assert.deepEqual(mailActions({ status: 'live' }), { details: true, results: false });
  assert.deepEqual(mailActions({ status: 'ended' }), { details: false, results: true });

  const at = '2026-01-01T10:00:00Z';
  assert.equal(requestOutcome({ results: { state: 'sent', sentAt: at } }, 'results', at).tone, 'success');
  assert.match(requestOutcome({ results: { state: 'sent', sentAt: at } }, 'results', at).message, /results/);
  assert.equal(requestOutcome({ details: { state: 'sent', sentAt: '2025-12-31T10:00:00Z' } }, 'details', at).tone, 'info');
  const failed = requestOutcome({ started: { state: 'failed', error: 'smtp down' } }, 'started', at);
  assert.equal(failed.tone, 'error');
  assert.match(failed.message, /smtp down/);
  assert.equal(requestOutcome(null, 'details', at).tone, 'info');
});

test('split ratio: clamping, pointer and keyboard', () => {
  assert.equal(clampRatio(undefined), DEFAULT_RATIO);
  assert.equal(clampRatio('junk'), DEFAULT_RATIO);
  assert.equal(clampRatio(0.05), MIN_RATIO);
  assert.equal(clampRatio(2), MAX_RATIO);
  assert.equal(clampRatio('0.5'), 0.5);
  assert.equal(ratioAt(150, { left: 100, width: 200 }), 0.25);
  assert.equal(ratioAt(0, { left: 0, width: 0 }), DEFAULT_RATIO);
  assert.equal(keyRatio(0.4, 'ArrowRight'), 0.42);
  assert.equal(keyRatio(0.4, 'ArrowLeft'), 0.38);
  assert.equal(keyRatio(0.4, 'PageUp'), 0.5);
  assert.equal(keyRatio(0.25, 'PageDown'), MIN_RATIO);
  assert.equal(keyRatio(0.4, 'Home'), MIN_RATIO);
  assert.equal(keyRatio(0.4, 'End'), MAX_RATIO);
  assert.equal(keyRatio(0.6, 'Enter'), DEFAULT_RATIO);
  assert.equal(keyRatio(0.4, 'a'), null);
  assert.deepEqual(splitStyle(0.3), { question: '0.3fr', answer: '0.7fr', percent: 30 });
});

test('the paper shows a focusable separator only for split (code/query) questions', () => {
  const handle = str(splitHandle());
  assert.match(handle, /role="separator"/);
  assert.match(handle, /tabindex="0"/);
  assert.match(handle, /aria-orientation="vertical"/);
  assert.match(handle, /aria-valuemin="20"\s+aria-valuemax="75"\s+aria-valuenow="40"/);
  const coding = str(questionMarkup({ id: 'q', type: 'coding', text: 'x', marks: 1 }, 0, 2));
  assert.match(coding, /exam-q-layout is-split/);
  assert.match(coding, /data-exam-split/);
  const mcq = str(questionMarkup({ id: 'q', type: 'mcq', text: 'x', marks: 1, mcq: { options: [] } }, 0, 2));
  assert.doesNotMatch(mcq, /data-exam-split/);
});

test('old /<studentId>/submission links lead to the right page', () => {
  const sid = '0123456789ab';
  assert.equal(legacySubmissionTarget(sid, { mentorRoom: '12345678901' }), `/exams/12345678901?tab=results&student=${sid}`);
  assert.equal(legacySubmissionTarget('../x', { mentorRoom: '12345678901', participantRoom: '22222222222' }), '/exams/22222222222');
  assert.equal(legacySubmissionTarget(sid, { participantRoom: '22222222222' }), '/exams/22222222222');
  assert.equal(legacySubmissionTarget(sid, {}), '/exams');
  assert.equal(legacySubmissionTarget('<script>'), '/exams');
});

test('the cookie notice stays out of full-screen (bare) pages', () => {
  const css = readFileSync(new URL('../../shell/shell.css', import.meta.url), 'utf8');
  assert.match(css, /body\[data-layout="bare"\] \.shell-cookie \{ display: none; \}/);
});
