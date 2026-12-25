import assert from 'node:assert/strict';
import { test } from 'node:test';

import { QUESTION_BODY_RENDERERS, questionBody } from '../views/exam-question-bodies.js';
import { questionsTab } from '../views/exam-tabs.js';

test('the registry covers mcq, coding and query questions', () => {
  assert.deepEqual(Object.keys(QUESTION_BODY_RENDERERS), ['mcq', 'coding', 'query']);
  assert.ok(Object.isFrozen(QUESTION_BODY_RENDERERS));
});

test('the mcq body marks the correct option', () => {
  const markup = String(questionBody({ mcq: { options: ['A', 'B'], correctOptions: [1], multiSelect: false } }));
  const rows = markup.split('<tr').slice(2);
  assert.doesNotMatch(rows[0], /correct/);
  assert.match(rows[1], /pill-good">correct/);
  assert.match(markup, /Single answer/);
});

test('the coding body counts sample test cases', () => {
  const markup = String(questionBody({ coding: { allowedLanguages: ['python'], testCases: [
    { input: '1', expectedOutput: '1', isSample: true }, { input: '2', expectedOutput: '4', isSample: false },
  ] } }));
  assert.match(markup, /2 \(1 sample\)/);
  assert.match(markup, /hidden/);
});

test('the query body says when the answer key is not frozen', () => {
  const markup = String(questionBody({ query: { datasetIds: ['d1'], answerKey: { frozen: false } } }));
  assert.match(markup, /not frozen/);
  assert.match(markup, /d1/);
});

test('an unknown question type has no body, and the tab still renders it', () => {
  assert.equal(questionBody({ type: 'essay' }), '');
  const tab = String(questionsTab({ paperVersion: 1, questions: [{ id: 'q1', title: 'Essay', type: 'essay', marks: 5 }] }));
  assert.match(tab, /Essay/);
});
