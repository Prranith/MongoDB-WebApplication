import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ExamDetailPresenter } from '../presenters/exam-detail.js';

function fakeApi() {
  const calls = [];
  let paperFails = 1;
  return {
    calls,
    endExam: async (roomId) => { calls.push(['end', roomId]); return { alreadyEnded: true }; },
    deleteExam: async (roomId) => { calls.push(['delete', roomId]); },
    exam: async (roomId, query) => { calls.push(['exam', roomId, query]); return { page: query.page, total: 60, limit: 25 }; },
    examPaper: async () => {
      calls.push(['paper']);
      if (paperFails-- > 0) throw new Error('paper down');
      return { questions: [] };
    },
  };
}

test('action() returns the end / delete specs with their follow-up', async () => {
  const api = fakeApi();
  const exam = new ExamDetailPresenter({ api, roomId: 'r1', signal: null });
  const end = exam.action('end');
  assert.equal(end.after, 'reopen');
  assert.equal(end.success({ alreadyEnded: true }), 'The exam had already ended');
  await end.run();
  const del = exam.action('delete');
  assert.equal(del.after, 'close');
  assert.equal(del.success, 'Exam deleted');
  await del.run();
  assert.deepEqual(api.calls, [['end', 'r1'], ['delete', 'r1']]);
});

test('action() rejects unknown kinds', () => {
  const exam = new ExamDetailPresenter({ api: fakeApi(), roomId: 'r1', signal: null });
  assert.throws(() => exam.action('lock'), /Unknown exam action "lock"/);
});

test('turnPage never goes below page 1 and search restarts at page 1', async () => {
  const api = fakeApi();
  const exam = new ExamDetailPresenter({ api, roomId: 'r1', signal: null });
  await exam.turnPage('prev');
  assert.equal(exam.roster.page, 1);
  await exam.turnPage('next');
  assert.equal(exam.roster.page, 2);
  assert.deepEqual(exam.rosterPages(), { page: 2, pages: 3 });
  await exam.search('  ada ');
  assert.equal(exam.roster.page, 1);
  assert.equal(exam.roster.q, 'ada');
});

test('paper() is cached and retried after a rejection', async () => {
  const api = fakeApi();
  const exam = new ExamDetailPresenter({ api, roomId: 'r1', signal: null });
  await assert.rejects(exam.paper(), /paper down/);
  const first = await exam.paper();
  const second = await exam.paper();
  assert.equal(first, second);
  assert.equal(api.calls.filter(([name]) => name === 'paper').length, 2);
});
