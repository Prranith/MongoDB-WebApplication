import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createMentorCommands } from '../presenters/mentor-commands.js';
import { WaitingRoom } from '../presenters/waiting-room.js';
import { ExamAccess } from '../services/exam-access.js';
import { ExamConfiguration } from '../services/exam-configuration.js';
import { PaperPreparation } from '../services/paper-preparation.js';
import { Poller, createPoller } from '../services/poller.js';

const memoryStore = () => {
  const data = new Map();
  return { data, get: (key, fallback = null) => (data.has(key) ? data.get(key) : fallback), set: (key, value) => data.set(key, value) };
};

test('ExamAccess joins, then remembers the details and the room', async () => {
  const calls = [];
  const exams = {
    get: async (roomId) => ({ roomId, role: 'guest' }),
    status: async (roomId) => ({ roomId, status: 'waiting' }),
    join: async (roomId, profile) => { calls.push([roomId, profile]); return { roomId: '12345678901', title: 'Quiz' }; },
  };
  const remembered = [];
  const profiles = memoryStore();
  const access = new ExamAccess({ exams, rooms: { remember: (...args) => remembered.push(args) }, profiles });

  assert.deepEqual(access.savedProfile('u1'), {});
  assert.equal((await access.open('r1')).role, 'guest');
  assert.equal((await access.status('r1')).status, 'waiting');
  const profile = { name: 'Ana', rollNo: '21CS1', branch: 'CSE', section: 'A' };
  const result = await access.join('r1', profile, { userId: 'u1', title: 'Guest title' });

  assert.equal(result.title, 'Quiz');
  assert.deepEqual(calls, [['r1', profile]]);
  assert.deepEqual(access.savedProfile('u1'), profile);
  assert.deepEqual(remembered, [['u1', { roomId: '12345678901', role: 'participant', title: 'Quiz' }]]);
});

test('ExamAccess keeps nothing when the join is refused', async () => {
  const profiles = memoryStore();
  const remembered = [];
  const access = new ExamAccess({
    exams: { join: async () => { throw Object.assign(new Error('Locked'), { status: 403 }); } },
    rooms: { remember: (...args) => remembered.push(args) }, profiles,
  });
  await assert.rejects(access.join('r1', { name: 'x' }, { userId: 'u1' }), /Locked/);
  assert.equal(profiles.data.size, 0);
  assert.deepEqual(remembered, []);
});

test('ExamAccess falls back to the guest title when the join result has none', async () => {
  const remembered = [];
  const access = new ExamAccess({
    exams: { join: async () => ({}) }, rooms: { remember: (...args) => remembered.push(args) }, profiles: memoryStore(),
  });
  await access.join('r9', {}, { userId: 'u2', title: 'From guest view' });
  assert.deepEqual(remembered, [['u2', { roomId: 'r9', role: 'participant', title: 'From guest view' }]]);
});

test('ExamConfiguration saves rules and an unconfirmed start time', async () => {
  const calls = [];
  const exams = {
    updateSettings: async (roomId, patch) => { calls.push(['settings', roomId, patch]); return { settings: { ...patch, saved: true } }; },
    setSchedule: async (roomId, body) => { calls.push(['schedule', roomId, body]); return {}; },
  };
  const config = new ExamConfiguration({ exams });
  assert.deepEqual(await config.saveRules('r1', { durationMinutes: 30 }), { durationMinutes: 30, saved: true });
  await config.setStartTime('r1', '2026-01-31T09:00:00.000Z');
  await config.setStartTime('r1', null);
  assert.deepEqual(calls.slice(1), [
    ['schedule', 'r1', { startAt: '2026-01-31T09:00:00.000Z', confirmed: false }],
    ['schedule', 'r1', { startAt: null, confirmed: false }],
  ]);
});

test('PaperPreparation runs one question: freeze, preview and expected outputs', async () => {
  const calls = [];
  const exams = {
    freezeAnswerKey: async (roomId, id) => { calls.push(['freeze', roomId, id]); return { count: 3, frozenAt: 't' }; },
    previewAnswerKey: async (roomId, id) => { calls.push(['preview', roomId, id]); return { query: 'q', preview: [] }; },
    testCaseOutputs: async (roomId, body, options) => { calls.push(['outputs', roomId, body, typeof options.onProgress]); return { outputs: [] }; },
  };
  const prep = new PaperPreparation({ exams });
  assert.equal((await prep.freezeAnswerKey('r1', 'q1')).count, 3);
  assert.equal((await prep.previewAnswerKey('r1', 'q1')).query, 'q');
  const coding = {
    templateType: 'solve_function',
    templates: { python: { editorialCode: 'print(1)', driverCode: 'solve()' } },
    testCases: [{ input: '1' }, { input: '2' }],
  };
  await prep.expectedOutputs('r1', coding, 'python', { onProgress: () => {} });
  await prep.expectedOutputs('r1', coding, 'java');
  assert.deepEqual(calls.slice(2), [
    ['outputs', 'r1', { language: 'python', editorialCode: 'print(1)', templateType: 'solve_function', driverCode: 'solve()', inputs: ['1', '2'] }, 'function'],
    ['outputs', 'r1', { language: 'java', editorialCode: '', templateType: 'solve_function', driverCode: '', inputs: ['1', '2'] }, 'undefined'],
  ]);
});

const fixedClock = (now) => ({ sync() {}, now: () => now, until: (iso) => Date.parse(iso) - now });

test('WaitingRoom shows the countdown meta and leaves when the exam opens', async () => {
  const now = Date.parse('2026-01-31T09:00:00Z');
  let status = { status: 'waiting', participantCount: 4, schedule: { startAt: '2026-01-31T09:00:03Z', confirmed: true } };
  const room = new WaitingRoom({
    exam: { roomId: 'r1', participantCount: 2, schedule: null, serverTime: '' },
    access: { status: async () => status }, clock: fixedClock(now),
  });
  assert.match(room.view().meta, /^2 student\(s\) joined$/);
  assert.equal(room.pollDelay() > 1000, true);

  assert.equal(await room.poll(), 'stay');
  assert.match(room.view().meta, /^4 student\(s\) joined · starts /);
  assert.equal(room.pollDelay(), 1000, 'polls every second in the last five seconds');

  status = { status: 'live' };
  assert.equal(await room.poll(), 'leave');
  status = { status: 'waiting', me: { removed: true } };
  assert.equal(await room.poll(), 'leave');
  assert.equal(await room.poll({ isAborted: () => true }), 'gone');
});

test('mentor commands: start asks first, delete warns about answers, failures resolve false', async () => {
  const asked = [];
  const toasts = [];
  const errors = [];
  const calls = [];
  const lifecycle = {
    schedulePending: () => false,
    needsForce: () => true,
    start: async () => { calls.push('start'); return { alreadyLive: false }; },
    remove: async () => { throw new Error('nope'); },
    toggleLock: async () => { calls.push('lock'); },
    end: async () => ({ alreadyEnded: true }),
    confirmSchedule: async () => calls.push('confirm'),
  };
  const ui = {
    confirm: async (title, body) => { asked.push([title, body]); return true; },
    toast: (message) => toasts.push(message),
    toastError: (error) => errors.push(error.message),
  };
  const commands = createMentorCommands({ lifecycle, ui, readyToOpen: async () => true });
  assert.equal(commands.start, commands['start-now']);
  assert.deepEqual(Object.keys(commands).sort(), ['confirm', 'delete', 'end', 'lock', 'start', 'start-now']);

  const store = { questions: [] };
  assert.equal(await commands.start.execute({ exam: { roomId: 'r' }, store }), true);
  assert.equal(await commands.confirm.execute({ exam: { roomId: 'r' }, store }), false, 'nothing to confirm without a schedule');
  assert.equal(await commands.lock.execute({ exam: { locked: false } }), true);
  assert.equal(await commands.end.execute({ exam: {} }), true);
  assert.equal(await commands.delete.execute({ exam: {} }), false);

  assert.deepEqual(calls, ['start', 'lock']);
  assert.equal(asked[0][0], 'Start the exam?');
  assert.match(asked.at(-1)[1], /all answers and results/);
  assert.deepEqual(toasts, ['The exam is live.', 'Joining is locked: only students already in can continue.', 'The exam had already ended.']);
  assert.deepEqual(errors, ['nope']);
});

test('Poller runs at once, never overlaps, backs off after errors and stops cleanly', async () => {
  const listeners = new Map();
  globalThis.document = {
    hidden: false,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  };
  try {
    let runs = 0;
    const errors = [];
    const delays = [];
    const poller = createPoller(async () => { runs += 1; if (runs === 1) throw new Error('down'); }, {
      delay: () => { delays.push(runs); return 5; }, onError: (error) => errors.push(error.message),
    });
    assert.ok(poller instanceof Poller);
    poller.start();
    poller.start();
    assert.equal(listeners.has('visibilitychange'), true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    poller.stop();
    const after = runs;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(errors, ['down']);
    assert.ok(after >= 2, `ran ${after} times`);
    assert.equal(runs, after, 'no run after stop');
    assert.equal(listeners.has('visibilitychange'), false);
  } finally {
    delete globalThis.document;
  }
});
