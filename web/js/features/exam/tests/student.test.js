import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnswerBook, SubmissionKeys } from '../model/answers.js';
import { customRunView, gradeView, queryResultView, querySummary, sampleRunView, verdictInfo } from '../model/run-results.js';
import { ExitDebouncer, PasteGuard, removalInfo, violationFor, violationWarning } from '../model/proctoring.js';
import { scheduleChip, startAction, studentPollDelay, waitState } from '../model/schedule.js';

const coding = { id: 'c', type: 'coding', coding: { allowedLanguages: ['python', 'java'], templates: { python: { starterCode: 'print()' }, java: { starterCode: 'class S{}' } } } };
const mcq = { id: 'm', type: 'mcq', mcq: { options: ['a', 'b', 'c'], multiSelect: true } };
const single = { id: 's', type: 'mcq', mcq: { options: ['a', 'b'], multiSelect: false } };
const query = { id: 'q', type: 'sql_query', query: {} };

test('answer book tracks drafts, payloads and progress', () => {
  const book = new AnswerBook([coding, mcq, single, query]);
  assert.equal(book.language(coding), 'python');
  assert.equal(book.code(coding), 'print()');
  book.setCode(coding, 'java', 'class A{}');
  book.setLanguage(coding, 'java');
  assert.deepEqual(book.payload(coding), { code: 'class A{}', language: 'java' });
  book.chooseOption(mcq, 2);
  book.chooseOption(mcq, 0);
  book.chooseOption(mcq, 2);
  assert.deepEqual(book.payload(mcq), { selectedOptions: [0] });
  book.chooseOption(single, 0);
  book.chooseOption(single, 1);
  assert.deepEqual(book.payload(single), { selectedOptions: [1] });
  assert.equal(book.hasValue(query), false);
  assert.deepEqual(book.progress(), { answered: 3, total: 4 });
  book.markSubmitted(single, { score: 1 });
  assert.equal(book.status(single), 'submitted');
});

test('answer book restores submissions and reconciles paper updates', () => {
  const book = new AnswerBook([coding, mcq, query]);
  book.restore([
    { questionId: 'c', answer: { code: 'x', language: 'java' }, graded: { score: 2 }, submittedAt: '2026-01-01T00:00:00Z' },
    { questionId: 'q', answer: { query: 'SELECT 1' }, graded: { score: 1 }, submittedAt: '2026-01-01T00:00:00Z', draftSavedAt: '2026-01-01T00:01:00Z' },
    { questionId: 'gone', answer: {} },
  ]);
  assert.equal(book.status(coding), 'submitted');
  assert.equal(book.language(coding), 'java');
  assert.equal(book.status(query), 'draft');
  assert.equal(book.query(query), 'SELECT 1');
  book.reconcile([coding, { ...query, type: 'mongo_query' }]);
  assert.equal(book.status(coding), 'submitted');
  assert.equal(book.status({ ...query, type: 'mongo_query' }), 'unattempted');
});

test('submission keys stay stable for the same answer', () => {
  let n = 0;
  const keys = new SubmissionKeys(() => `k${++n}`);
  assert.equal(keys.keyFor('q', 'A'), 'k1');
  assert.equal(keys.keyFor('q', 'A'), 'k1');
  assert.equal(keys.keyFor('q', 'B'), 'k2');
  keys.settle('q');
  assert.equal(keys.keyFor('q', 'B'), 'k3');
});

test('run and grade views hide hidden data', () => {
  const samples = sampleRunView({ passed: 1, total: 2, cases: [
    { index: 0, passed: true, ok: true, input: '1', expectedOutput: '2', stdout: '2' },
    { index: 1, passed: false, ok: false, status: 'timeout' }] });
  assert.equal(samples.cases[1].word, 'Time limit exceeded');
  const grade = gradeView({ verdict: 'partial', score: 5, maxScore: 10, passed: 1, total: 3, revealsLeft: 2,
    cases: [{ index: 0, hidden: false, passed: true, verdict: 'accepted', input: '1', expectedOutput: '2', actualOutput: '2' },
      { index: 1, hidden: true, passed: false, verdict: 'wrong_answer' }, { index: 2, hidden: true, passed: false, verdict: 'wrong_answer' }],
    revealed: { index: 2, expectedOutput: '9', actualOutput: '8' } });
  assert.equal(grade.cases[1].label, 'Hidden case 1');
  assert.equal(grade.cases[1].expected, null);
  assert.equal(grade.cases[2].expected, '9');
  assert.equal(grade.cases[2].input, null);
  assert.equal(grade.verdict.tone, 'partial');
  const custom = customRunView({ results: [{ actual: { ok: true, stdout: '3' }, expected: { stdout: '3' }, verdict: 'accepted' }] });
  assert.equal(custom.verdict.label, 'Accepted');
  assert.equal(verdictInfo('nope').tone, 'fail');
  assert.equal(querySummary(queryResultView({ columns: ['a'], rows: [[1]], count: 1, durationMs: 3 })), '1 row · 3 ms');
  assert.equal(queryResultView({ documents: [{}, {}], count: 2 }).kind, 'documents');
});

test('proctoring guards', () => {
  const guard = new PasteGuard({ windowMs: 1000 });
  guard.copied('abc', true);
  assert.deepEqual(guard.paste(' abc\r', 0), { allow: true, report: false });
  assert.deepEqual(guard.paste('other', 0), { allow: false, report: true });
  assert.deepEqual(guard.paste('other', 500), { allow: false, report: false });
  assert.deepEqual(guard.paste('other', 1600), { allow: false, report: true });
  const exits = new ExitDebouncer({ windowMs: 1000 });
  assert.ok(exits.shouldReport(0));
  assert.ok(!exits.shouldReport(400));
  assert.equal(violationFor('tab-hidden', { fullscreenRequired: true }), 'fullscreen_exit');
  assert.equal(violationFor('paste', { blockCopyPaste: false }), null);
  assert.match(violationWarning('copy_paste', { copyPasteAttempts: 1, limits: { copyPasteAttempts: 3 } }).message, /1 of 3/);
  assert.equal(removalInfo({ reason: 'Removed by mentor' }).chip, 'BLOCKED BY MENTOR');
  assert.equal(removalInfo({ reason: 'Fullscreen exit limit reached' }).chip, 'BLOCKED BY SYSTEM');
});

test('schedule states', () => {
  const now = Date.parse('2026-01-01T10:00:00Z');
  const later = { startAt: '2026-01-01T11:00:00Z', confirmed: false };
  assert.equal(startAction({ status: 'waiting', schedule: null, now }).action, 'start');
  assert.equal(startAction({ status: 'waiting', schedule: later, now }).action, 'confirm');
  assert.equal(startAction({ status: 'waiting', schedule: { ...later, confirmed: true }, now }).action, 'start-now');
  assert.equal(startAction({ status: 'waiting', schedule: { startAt: '2026-01-01T09:00:00Z', confirmed: true }, now }).action, 'none');
  assert.equal(startAction({ status: 'live', schedule: later, now }), null);
  const chip = scheduleChip({ status: 'waiting', schedule: { ...later, confirmed: true }, now, formatWhen: () => 'W', formatCountdown: () => 'C' });
  assert.equal(chip.text, 'W · in C');
  assert.equal(waitState({ schedule: later, now, startingSince: null }).kind, 'idle');
  assert.equal(waitState({ schedule: { ...later, confirmed: true }, now, startingSince: null }).kind, 'countdown');
  assert.equal(waitState({ schedule: { startAt: '2026-01-01T09:59:00Z', confirmed: true }, now, startingSince: now - 100_000 }).kind, 'idle');
  assert.equal(studentPollDelay(100, () => 0.5), 3000);
  assert.equal(studentPollDelay(10000, () => 0.5), 15000);
});
