import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinErrorMessage, validateJoin } from '../model/join.js';
import { ActiveExams } from '../services/active-exams.js';
import { AutosaveQueue } from '../services/autosave.js';
import { PaperStore } from '../services/paper-store.js';
import { newQuestion } from '../model/questions.js';

const memoryStore = () => {
  const data = new Map();
  return { get: (k, d = null) => (data.has(k) ? structuredClone(data.get(k)) : d), set: (k, v) => data.set(k, structuredClone(v)), remove: (k) => data.delete(k) };
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('join form validation mirrors the server', () => {
  const ok = validateJoin({ name: '  Ada   Lovelace ', rollNo: '21cs-01', branch: ' cse ', section: '' });
  assert.deepEqual(ok.errors, {});
  assert.deepEqual(ok.profile, { name: 'Ada Lovelace', rollNo: '21CS-01', branch: 'CSE', section: 'A' });
  const bad = validateJoin({ name: 'A1', rollNo: 'x', branch: '', section: 'too-long-section' });
  assert.deepEqual(Object.keys(bad.errors).sort(), ['branch', 'name', 'rollNo', 'section']);
  assert.match(joinErrorMessage({ code: 'EXAM_LOCKED' }), /locked/);
  assert.match(joinErrorMessage({ status: 404 }), /No exam/);
  assert.equal(joinErrorMessage({ code: 'X', message: 'Server says no' }), 'Server says no');
});

test('active exams per account expire and forget', () => {
  let now = 1_000_000;
  const rooms = new ActiveExams({ store: memoryStore(), now: () => now });
  rooms.remember('u1', { roomId: '11111111111', role: 'mentor', title: 'A' });
  rooms.remember('u1', { roomId: '22222222222', role: 'participant', title: 'B' });
  rooms.remember('u1', { roomId: '11111111111', role: 'mentor', title: 'A2' });
  assert.equal(rooms.active('u1', 'mentor').title, 'A2');
  assert.deepEqual(rooms.recent('u1').map((r) => r.roomId), ['11111111111', '22222222222']);
  assert.equal(rooms.active('u2', 'mentor'), null);
  rooms.forget('u1', '22222222222');
  assert.equal(rooms.active('u1', 'participant'), null);
  assert.equal(rooms.recent('u1').length, 2);
  rooms.forget('u1', '22222222222', { everywhere: true });
  assert.equal(rooms.recent('u1').length, 1);
  now += 25 * 3600_000;
  assert.equal(rooms.active('u1', 'mentor'), null);
});

test('autosave debounces and never overlaps saves of one question', async () => {
  const saves = [];
  const states = [];
  let release;
  const queue = new AutosaveQueue({
    delay: 10,
    save: (id) => { saves.push(id); return new Promise((resolve) => { release = resolve; }); },
    onState: (id, state) => states.push(state),
  });
  queue.schedule('q1');
  queue.schedule('q1');
  await wait(25);
  assert.deepEqual(saves, ['q1']);
  queue.schedule('q1');
  await wait(25);
  assert.deepEqual(saves, ['q1'], 'second save waits for the first');
  release();
  await wait(5);
  assert.deepEqual(saves, ['q1', 'q1']);
  release();
  await queue.flushAll();
  assert.equal(queue.busy, false);
  assert.ok(states.includes('saved'));
  queue.dispose();
});

test('paper store saves changes once and keeps edits made during a save', async () => {
  const payloads = [];
  let release;
  const q = newQuestion('mcq', 'Q1');
  const store = new PaperStore({
    questions: [q], delay: 5,
    save: (payload) => { payloads.push(payload); return new Promise((resolve) => { release = () => resolve({ questions: payload }); }); },
  });
  assert.equal(store.status, 'saved');
  store.update('Q1', (current) => { current.title = 'First'; });
  assert.equal(store.status, 'dirty');
  const flushing = store.flush();
  store.update('Q1', (current) => { current.title = 'Second'; });
  release();
  await wait(5);
  release?.();
  await flushing;
  assert.equal(payloads.length, 2);
  assert.equal(payloads[1][0].title, 'Second');
  assert.equal(store.status, 'saved');
  const undo = store.remove('Q1');
  assert.equal(store.questions.length, 0);
  undo();
  assert.equal(store.questions.length, 1);
  store.readOnly = true;
  store.update('Q1', (current) => { current.title = 'ignored'; });
  assert.equal(store.find('Q1').title, 'Second');
  store.dispose();
});

test('paper store reports failures and recovers on retry', async () => {
  let fail = true;
  const store = new PaperStore({
    questions: [newQuestion('coding', 'C1')], delay: 1000,
    save: async (payload) => { if (fail) throw Object.assign(new Error('Bad paper'), { status: 422 }); return { questions: payload }; },
  });
  store.update('C1', (current) => { current.marks = 3; });
  await assert.rejects(store.flush(), /Bad paper/);
  assert.equal(store.status, 'error');
  fail = false;
  await store.flush();
  assert.equal(store.status, 'saved');
  store.dispose();
});
