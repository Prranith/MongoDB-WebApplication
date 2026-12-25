import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryResult, looseImages, questionText } from '../views/shared/question-body.js';
import { submissionsMarkup } from '../views/shared/submission-viewer.js';
import { notice, statusChip, typeChip } from '../views/shared/ui.js';

const str = (fragment) => String(fragment);

test('fragments nest without double escaping and escape user data', () => {
  const chip = str(statusChip('live'));
  assert.match(chip, /^<span class="exam-chip exam-chip-live"><span class="exam-pulse"/);
  assert.match(str(typeChip('sql_query')), /exam-qtype-sql">SQL</);
  const box = str(notice('<Oops>', 'x & y', ''));
  assert.match(box, /&lt;Oops&gt;/);
  assert.match(box, /<p class="muted">x &amp; y<\/p>/);
});

test('query results render tables and documents safely', () => {
  const table = str(queryResult({ columns: ['a<b>'], rows: [[null], ['<i>']], count: 2 }));
  assert.match(table, /<th>a&lt;b&gt;<\/th>/);
  assert.match(table, /<td class="muted">NULL<\/td>/);
  assert.match(table, /<td class="">&lt;i&gt;<\/td>/);
  const docs = str(queryResult({ documents: [{ x: '<b>' }], count: 1 }));
  assert.match(docs, /<pre class="exam-code exam-docs">/);
  assert.doesNotMatch(docs, /<b>/);
});

test('question text and loose images', () => {
  const q = { text: 'Hi [media:m1]', media: [{ id: 'm1', url: '/api/v1/media/m1' }, { id: 'm2', name: '"x"' }] };
  assert.match(str(questionText(q)), /<img class="exam-md-img" loading="lazy" src="\/api\/v1\/media\/m1"/);
  const images = str(looseImages(q));
  assert.match(images, /src="\/api\/v1\/media\/m2"/);
  assert.doesNotMatch(images, /m1/);
  assert.equal(str(looseImages({ text: '', media: [] })), '');
});

test('submission markup', () => {
  const questions = [
    { id: 'a', type: 'mcq', title: 'Pick', mcq: { options: ['<one>', 'two'], correctOptions: [1] } },
    { id: 'b', type: 'coding', title: 'Code' },
    { id: 'c', type: 'sql_query', title: 'Q' },
  ];
  const out = String(submissionsMarkup(questions, [
    { questionId: 'a', questionType: 'mcq', answer: { selectedOptions: [0] }, graded: { score: 0, maxScore: 1, verdict: 'wrong_answer' } },
    { questionId: 'b', questionType: 'coding', answer: { code: 'print("<x>")', language: 'python' }, graded: null, draftSavedAt: '2026-01-01T00:00:00Z' },
  ]));
  assert.match(out, /<li class="is-chosen ">/);
  assert.match(out, /&lt;one&gt;/);
  assert.match(out, /<span class="exam-verdict exam-verdict-fail">Wrong answer<\/span>/);
  assert.match(out, /print\(&quot;&lt;x&gt;&quot;\)/);
  assert.match(out, /Draft only/);
  assert.match(out, /Not attempted/);
});
