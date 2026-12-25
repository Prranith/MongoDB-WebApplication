import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fromServer, maxScore, newQuestion, newQuestionId, questionSnippet, removeOption, setMultiSelect, toPayload, toggleCorrect, toggleLanguage,
} from '../model/questions.js';
import { QUERY_PLACEHOLDER, questionKind } from '../model/question-kinds.js';
import { outputFailure, paperProblems, preparationSteps, withOutputs } from '../model/readiness.js';
import { buildPaperFile, readPaperFile, remapPaper } from '../model/paper-transfer.js';

test('new questions are valid by default and project to the wire shape', () => {
  const mcq = toPayload(newQuestion('mcq', 'Q1'));
  assert.deepEqual(mcq.mcq, { options: ['', '', '', ''], correctOptions: [0], multiSelect: false, partialCredit: false });
  const coding = toPayload(newQuestion('coding', 'Q2'));
  assert.deepEqual(coding.coding.allowedLanguages, ['python', 'cpp', 'c', 'java', 'javascript']);
  assert.equal(coding.coding.testCases[0].isSample, true);
  const sql = toPayload({ ...newQuestion('sql_query', 'Q3'), media: [{ id: 'm1', url: '/x' }] });
  assert.deepEqual(sql.mediaIds, ['m1']);
  assert.equal('answerKey' in sql.query, false);
  assert.match(newQuestionId(() => 0.123456789), /^[A-Z0-9]{8}$/);
});

test('fromServer fills parts and media', () => {
  const q = fromServer({ id: 'a', type: 'coding', marks: 5, media: [{ id: 'm', url: '/api/v1/media/m' }],
    coding: { allowedLanguages: ['python'], templateType: 'scratch', templates: { python: { starterCode: 'x' } }, testCases: [] } });
  assert.equal(q.coding.templates.python.starterCode, 'x');
  assert.equal(q.coding.templates.java.editorialCode, '');
  assert.equal(toPayload(q).coding.templates.java, undefined);
  assert.equal(maxScore([q, { marks: '2' }]), 7);
  assert.equal(questionSnippet({ text: 'See [media:a1] now' }), 'See [image] now');
});

test('mcq helpers keep a valid key', () => {
  let mcq = newQuestion('mcq').mcq;
  mcq = setMultiSelect(mcq, true);
  mcq = toggleCorrect(mcq, 2, true);
  assert.deepEqual(mcq.correctOptions, [0, 2]);
  mcq = removeOption(mcq, 0);
  assert.deepEqual(mcq.correctOptions, [1]);
  mcq = setMultiSelect(toggleCorrect(mcq, 0, true), false);
  assert.deepEqual(mcq.correctOptions, [0]);
  assert.equal(removeOption({ options: ['a', 'b'], correctOptions: [0] }, 0).options.length, 2);
});

test('languages: one must stay allowed and order is canonical', () => {
  const coding = { allowedLanguages: ['java'] };
  assert.equal(toggleLanguage(coding, 'java'), null);
  assert.deepEqual(toggleLanguage(coding, 'python').allowedLanguages, ['python', 'java']);
});

test('preparation steps and problems', () => {
  const coding = newQuestion('coding', 'C1');
  coding.coding.templates.cpp.editorialCode = 'int main(){}';
  const query = newQuestion('mongo_query', 'M1');
  query.query.datasetIds = ['d1'];
  const frozen = { ...newQuestion('sql_query', 'S1'), query: { datasetIds: ['d1'], expectedQuery: 'SELECT 1', answerKey: { frozen: true } } };
  assert.deepEqual(preparationSteps([coding, query, frozen]), [
    { kind: 'outputs', questionId: 'C1', language: 'cpp' }, { kind: 'freeze', questionId: 'M1' }]);
  const problems = paperProblems([newQuestion('mcq'), coding, newQuestion('sql_query')]);
  assert.equal(problems.length, 3);
  assert.match(problems[2], /no dataset/);
  const filled = withOutputs([{ input: '1' }, { input: '2' }], [{ index: 0, ok: true, stdout: '2\n' }, { index: 1, ok: false, stderr: 'boom' }]);
  assert.equal(filled[0].expectedOutput, '2');
  assert.equal(filled[1].expectedOutput, undefined);
  assert.equal(outputFailure([{ index: 1, ok: false, stderr: 'boom' }]), 'Case 2: boom');
});

test('paper export round-trips and remaps ids', () => {
  const q = { ...newQuestion('sql_query', 'S1'), text: 'Look [media:old]', media: [{ id: 'old', name: 'a.png', mimeType: 'image/png' }] };
  q.query.datasetIds = ['d-old'];
  const file = buildPaperFile({ title: 'T', settings: { timed: true }, questions: [q] },
    [{ datasetId: 'd-old', name: 'users', documents: [{ a: 1 }] }], [{ id: 'old', name: 'a.png', mimeType: 'image/png', dataUri: 'data:image/png;base64,AA==' }]);
  const read = readPaperFile(JSON.stringify(file));
  assert.equal(read.title, 'T');
  assert.equal(read.settings.timed, true);
  assert.equal(read.datasets[0].documents.length, 1);
  const [mapped] = remapPaper(read.questions, new Map([['d-old', 'd-new']]), new Map([['old', { id: 'new', url: '/api/v1/media/new' }]]));
  assert.equal(mapped.text, 'Look [media:new]');
  assert.deepEqual(mapped.query.datasetIds, ['d-new']);
  assert.deepEqual(mapped.media.map((m) => m.id), ['new']);
});

test('legacy paper files are converted', () => {
  const legacy = { title: 'Old', timed: '1', duration: '30', questions: [
    { id: 'X1', type: 'mcq', text: 'pick', marks: 5, options: ['a', 'b'], correctOption: 1 },
    { id: 'X2', type: 'query', text: 'q', marks: 3, datasetIds: ['d1'], expectedQuery: 'db.c.find()' }],
    datasets: [{ datasetId: 'd1', name: 'c', docs: [{ x: 1 }] }] };
  const read = readPaperFile(JSON.stringify(legacy));
  assert.equal(read.settings.durationMinutes, 30);
  assert.deepEqual(read.questions[0].mcq.correctOptions, [1]);
  assert.equal(read.questions[1].type, 'mongo_query');
  assert.equal(read.datasets[0].documents.length, 1);
});

test('question kinds: every type maps to one strategy that round-trips its part', () => {
  assert.deepEqual(['mcq', 'coding', 'mongo_query', 'sql_query'].map((type) => questionKind(type).id), ['mcq', 'coding', 'query', 'query']);
  assert.equal(questionKind('unknown').id, 'query');
  for (const type of ['mcq', 'coding', 'mongo_query', 'sql_query']) {
    const kind = questionKind(type);
    const q = newQuestion(type, 'Q1');
    assert.deepEqual(Object.keys(q).filter((key) => ['mcq', 'coding', 'query'].includes(key)), [kind.part], type);
    assert.deepEqual(toPayload(fromServer(toPayload(q)))[kind.part], kind.payload(q[kind.part]), type);
  }
  assert.equal(newQuestion('sql_query').query.expectedQuery, QUERY_PLACEHOLDER.sql_query);
  assert.deepEqual(questionKind('mcq').problems({ options: ['a', ' '] }), ['an option is empty']);
  assert.deepEqual(questionKind('coding').preparation(newQuestion('coding', 'C')), []);
});
