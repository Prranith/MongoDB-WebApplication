import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ArchiveSession, MAX_ARCHIVE_BYTES } from '../presenters/archive-session.js';

const archive = {
  exam: { title: 'Final quiz', maxScore: 10 },
  questions: [{ id: 'q1', type: 'mcq', marks: 10, title: 'Q', options: ['a', 'b'], correct: 0 }],
  leaderboard: [
    { studentId: 's1', name: 'Al', rollNo: '1', score: 10, rank: 1 },
    { studentId: 's2', name: 'Bea', rollNo: '2', score: 4, rank: 2 },
  ],
  submissions: { s1: [{ questionId: 'q1' }] },
};
const file = (text, size = text.length) => ({ size, text: async () => text });
const port = () => ({ errors: [], toastError(error, fallback) { this.errors.push(error?.message || fallback); } });

test('opens an archive and pages its results in memory', async () => {
  const session = new ArchiveSession({ ui: port() });
  assert.equal(await session.open(file(JSON.stringify(archive))), true);
  const page = await session.source().load({ sort: 'score', q: '', offset: 0, limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 1);
  assert.equal(page.maxScore, 10);
  assert.deepEqual(await session.submissions({ studentId: 's1' }), [{ questionId: 'q1' }]);
  assert.deepEqual(await session.submissions({ studentId: 's9' }), []);
  assert.equal(session.exportData().title, 'Final quiz');
  assert.equal(session.exportData().rows.length, 2);
});

test('refuses files that are too large or not archives', async () => {
  const ui = port();
  const session = new ArchiveSession({ ui });
  assert.equal(await session.open(file('{}', MAX_ARCHIVE_BYTES + 1)), false);
  assert.equal(await session.open(file('not json')), false);
  assert.equal(await session.open(file('{"hello": 1}')), false);
  assert.equal(session.isOpen, false);
  assert.equal(ui.errors.length, 3);
  assert.equal(await session.open(null), false);
});
