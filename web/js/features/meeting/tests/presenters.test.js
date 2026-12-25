import test from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../../../core/store.js';
import { CREATE_HINTS, CreateMeetingPresenter } from '../controller/create-presenter.js';
import { JOIN_ERRORS, JoinMeetingPresenter } from '../controller/join-presenter.js';
import { RoomPresenter } from '../controller/room-presenter.js';
import { MeetingDirectory } from '../services/meeting-directory.js';

const ROOM = '12345678901';
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A recording passive view. */
function recorder(extra = {}) {
  const log = [];
  return new Proxy({ log, ...extra }, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => { log.push([key, ...args]); };
    },
  });
}

const names = (log) => log.map(([name]) => name);
const signedIn = (user = { name: 'Ada' }) => new Store({ user });
const notifier = () => {
  const sent = [];
  return { sent, failure: (error, fallback) => sent.push([error?.message, fallback]) };
};

// ── MeetingDirectory ─────────────────────────────────────────────────────────

test('MeetingDirectory passes reserve, create and status to the API client', async () => {
  const seen = [];
  const api = {
    reserve: async () => { seen.push(['reserve']); return { roomId: ROOM }; },
    create: async (body) => { seen.push(['create', body]); return { roomId: ROOM }; },
    status: async (...args) => { seen.push(['status', ...args]); return {}; },
  };
  const rooms = new MeetingDirectory(api);
  await rooms.reserve();
  await rooms.create({ title: 'T', roomId: ROOM, reservationToken: 'tok', extra: 'dropped' });
  await rooms.status(ROOM);
  assert.deepEqual(seen, [['reserve'], ['create', { title: 'T', roomId: ROOM, reservationToken: 'tok' }], ['status', ROOM]]);
});

// ── CreateMeetingPresenter ───────────────────────────────────────────────────

function createHarness({ session = signedIn(), reserve, create, draft = {} } = {}) {
  const view = recorder({ typed: { name: 'Ada', title: 'Standup' }, values: () => ({ ...view.typed }) });
  const went = [];
  const intents = [];
  const asked = [];
  const drafts = { saved: [], cleared: 0, load: () => draft, save: (d) => drafts.saved.push(d), clear: () => { drafts.cleared += 1; } };
  const notify = notifier();
  const presenter = new CreateMeetingPresenter({
    rooms: { reserve: reserve ?? (async () => ({ roomId: ROOM, display: '123 4567 8901', token: 'tok' })), create: create ?? (async (body) => ({ roomId: ROOM, body })) },
    calls: { setIntent: (...a) => intents.push(a) },
    session,
    requireSignIn: (reason, then) => asked.push({ reason, then }),
    navigate: (path) => went.push(path),
    drafts,
    notify,
    view,
  });
  return { presenter, view, went, intents, asked, drafts, notify, session };
}

test('create page fills from the draft, reserves an ID and focuses', async () => {
  const { presenter, view } = createHarness({ draft: { title: 'Saved title' } });
  presenter.start();
  await tick();
  assert.deepEqual(view.log, [
    ['fill', { name: 'Ada', title: 'Saved title' }],
    ['showRoom', ...CREATE_HINTS.reserving], ['setPending', true],
    ['focusFirst'],
    ['showRoom', '123 4567 8901', CREATE_HINTS.reserved], ['setPending', false],
  ]);
  assert.equal(presenter.reservation.token, 'tok');
});

test('create page explains a signed-out, rate-limited or failed reservation', async () => {
  const out = createHarness({ session: new Store({ user: null }) });
  await out.presenter.reserve();
  assert.deepEqual(out.view.log, [['showRoom', ...CREATE_HINTS.signedOut]]);

  const limited = createHarness({ reserve: async () => { throw Object.assign(new Error('slow down'), { status: 429 }); } });
  await limited.presenter.reserve();
  assert.deepEqual(limited.view.log.slice(-2), [['showRoom', ...CREATE_HINTS.limited], ['setPending', false]]);

  const failed = createHarness({ reserve: async () => { throw new Error('down'); } });
  await failed.presenter.reserve();
  assert.deepEqual(failed.view.log.at(-2), ['showRoom', ...CREATE_HINTS.failed]);
});

test('create page ignores an older reservation that answers late', async () => {
  const answers = [];
  const { presenter, view } = createHarness({ reserve: () => new Promise((resolve) => answers.push(resolve)) });
  const first = presenter.reserve();
  const second = presenter.reserve();
  answers[1]({ roomId: 'new', display: 'NEW' });
  answers[0]({ roomId: 'old', display: 'OLD' });
  await Promise.all([first, second]);
  assert.equal(presenter.reservation.roomId, 'new');
  assert.ok(!view.log.some(([n, value]) => n === 'showRoom' && value === 'OLD'));
});

test('creating uses the reservation, clears the draft and opens the room', async () => {
  const { presenter, view, went, intents, drafts } = createHarness();
  await presenter.reserve();
  view.typed = { name: '  Ada   Lovelace ', title: 'Interview' };
  await presenter.create();
  assert.deepEqual(intents, [[ROOM, 'Ada Lovelace']]);
  assert.deepEqual(went, [`/meetings/${ROOM}`]);
  assert.equal(drafts.cleared, 1);
  assert.deepEqual(view.log.at(-1), ['creating', true]);
});

test('creating asks to sign in first, and reports a failure', async () => {
  const session = new Store({ user: null });
  const { presenter, asked } = createHarness({ session });
  await presenter.create();
  assert.equal(asked[0].reason, 'Sign in to create a meeting.');

  const failing = createHarness({ create: async () => { throw new Error('nope'); } });
  await failing.presenter.create();
  assert.deepEqual(failing.notify.sent, [['nope', 'Could not create the meeting']]);
  assert.deepEqual(failing.view.log.slice(-2), [['creating', true], ['creating', false]]);
});

test('create page keeps the draft and reacts to signing in', async () => {
  const { presenter, view, drafts, session } = createHarness({ session: new Store({ user: null }) });
  presenter.edited();
  assert.deepEqual(drafts.saved, [{ name: 'Ada', title: 'Standup' }]);
  session.set({ user: { name: 'Grace' } });
  presenter.sessionChanged();
  await tick();
  assert.ok(view.log.some(([n, value]) => n === 'fillNameIfEmpty' && value === 'Grace'));
  assert.ok(presenter.reservation);
});

// ── RoomPresenter ────────────────────────────────────────────────────────────

/** A MeetingService double: join() puts a call in place until it settles. */
function fakeCalls({ joinResult = Promise.resolve(), intent = null } = {}) {
  const calls = {
    current: null,
    restored: 0,
    joins: [],
    takeIntent: () => intent,
    isIn: (roomId) => calls.current?.roomId === roomId,
    restore: () => { calls.restored += 1; },
    join(options) {
      calls.joins.push(options);
      calls.current = { roomId: options.roomId, store: { state: { title: 'T', display: 'D', phase: 'joining' } }, leave: async () => { calls.current = null; } };
      return joinResult.catch((error) => { calls.current = null; throw error; });
    },
  };
  return calls;
}

function roomHarness({ roomId = ROOM, calls = fakeCalls(), session = signedIn(), status } = {}) {
  const view = recorder();
  const asked = [];
  const notify = notifier();
  const presenter = new RoomPresenter({
    roomId,
    calls,
    rooms: { status: status ?? (async () => ({ title: 'Standup', participantCount: 2 })) },
    session,
    requireSignIn: (reason, then) => asked.push({ reason, then }),
    notify,
    view,
  });
  return { presenter, view, calls, asked, notify, session };
}

test('room page shows ended for an invalid id and sign-in when signed out', () => {
  const invalid = roomHarness({ roomId: '123' });
  invalid.presenter.start();
  assert.deepEqual(names(invalid.view.log), ['showEnded']);

  const out = roomHarness({ session: new Store({ user: null }) });
  out.presenter.start();
  out.presenter.signIn();
  assert.deepEqual(names(out.view.log), ['showSignIn']);
  assert.equal(out.asked[0].reason, 'Sign in to join the meeting.');
});

test('room page checks the meeting, then offers the pre-join form', async () => {
  const { presenter, view } = roomHarness();
  presenter.start();
  await tick();
  assert.deepEqual(view.log, [['showChecking'], ['showPrejoin', { title: 'Standup', count: 2, error: '', joining: false, name: 'Ada' }]]);
});

test('room page shows ended when the meeting does not exist', async () => {
  const { presenter, view } = roomHarness({ status: async () => { throw Object.assign(new Error('Not found'), { status: 404 }); } });
  presenter.start();
  await tick();
  assert.deepEqual(names(view.log), ['showChecking', 'showEnded']);
});

test('room page joins at once from a form intent, then shows the running call', async () => {
  const calls = fakeCalls({ intent: { roomId: ROOM, name: '  Bob ' } });
  const { presenter, view } = roomHarness({ calls });
  presenter.start();
  assert.equal(presenter.joining, true);
  assert.deepEqual(calls.joins, [{ roomId: ROOM, name: 'Bob' }]);
  assert.equal(calls.restored, 1);
  await tick();
  assert.equal(presenter.joining, false);
  assert.deepEqual(names(view.log), ['showInCall', 'showInCall']);
});

test('a failed join returns to the form with the error and the typed name', async () => {
  const calls = fakeCalls({ joinResult: Promise.reject(Object.assign(new Error('Meeting is full'), { status: 409 })) });
  const { presenter, view, notify } = roomHarness({ calls });
  presenter.submit('Zed');
  await tick();
  await tick();
  assert.deepEqual(view.log.at(-1), ['showPrejoin', { title: 'Standup', count: 2, error: 'Meeting is full', joining: false, name: 'Zed' }]);
  assert.deepEqual(notify.sent, [], 'server errors show inline only');
});

test('room page offers to switch from another meeting', async () => {
  const calls = fakeCalls();
  calls.current = { roomId: '99999999999', store: { state: { title: 'Other', display: '999' } }, leave: async () => { calls.current = null; } };
  const { presenter, view } = roomHarness({ calls });
  presenter.start();
  assert.deepEqual(view.log, [['showOtherCall', { title: 'Other', display: '999' }]]);
  await presenter.switchCall();
  assert.deepEqual(calls.joins, [{ roomId: ROOM, name: 'Ada' }]);
});

test('room page ignores changes while joining and stops after dispose', async () => {
  let settle;
  const calls = fakeCalls({ joinResult: new Promise((resolve) => { settle = resolve; }) });
  const { presenter, view } = roomHarness({ calls });
  presenter.join('Ada');
  const before = view.log.length;
  presenter.changed();
  assert.equal(view.log.length, before);
  presenter.dispose();
  settle();
  await tick();
  presenter.render();
  assert.equal(view.log.length, before);
});

// ── JoinMeetingPresenter ─────────────────────────────────────────────────────

function joinHarness({ session = signedIn(), lastRoom = '' } = {}) {
  const view = recorder();
  const went = [];
  const intents = [];
  const presenter = new JoinMeetingPresenter({
    calls: { setIntent: (...a) => intents.push(a) },
    session,
    navigate: (path) => went.push(path),
    lastRoom: () => lastRoom,
    view,
  });
  return { presenter, view, went, intents };
}

test('JoinMeetingPresenter prefills from the query, else the last room, and focuses the next field', () => {
  const fromQuery = joinHarness({ lastRoom: '10987654321' });
  fromQuery.presenter.start({ room: `https://x.test/j/${ROOM}` });
  assert.deepEqual(fromQuery.view.log, [['fill', { name: 'Ada', room: '123 4567 8901' }], ['focus', 'room']]);

  const fromLast = joinHarness({ session: signedIn(null), lastRoom: ROOM });
  fromLast.presenter.start({});
  assert.deepEqual(fromLast.view.log, [['fill', { name: '', room: '123 4567 8901' }], ['focus', 'name']]);

  const empty = joinHarness();
  empty.presenter.start({});
  assert.deepEqual(empty.view.log[0], ['fill', { name: 'Ada', room: '' }]);
});

test('JoinMeetingPresenter formats typed IDs but leaves pasted links alone', () => {
  const { presenter } = joinHarness();
  assert.equal(presenter.formatRoom('12345678901'), '123 4567 8901');
  assert.equal(presenter.formatRoom('https://x.test/j/1'), 'https://x.test/j/1');
});

test('JoinMeetingPresenter rejects a missing or malformed ID', () => {
  const h = joinHarness();
  h.presenter.start({});
  h.presenter.submit({ name: 'Ada', room: '' });
  h.presenter.submit({ name: 'Ada', room: '123' });
  assert.deepEqual(h.view.log.slice(-2), [['fail', JOIN_ERRORS.missing, 'room'], ['fail', JOIN_ERRORS.invalid, 'room']]);
  assert.equal(JOIN_ERRORS.missing, 'Enter the meeting ID shared by the host.');
  assert.equal(JOIN_ERRORS.invalid, 'Enter the 11-digit meeting ID, e.g. 123 4567 8901.');
  assert.deepEqual([h.intents, h.went], [[], []]);
});

test('JoinMeetingPresenter records the intent with a cleaned name (or the account name) and opens the room', () => {
  const h = joinHarness();
  h.presenter.start({});
  h.presenter.submit({ name: '  Grace  ', room: '123 4567 8901' });
  h.presenter.submit({ name: '   ', room: ROOM });
  assert.deepEqual(h.intents, [[ROOM, 'Grace'], [ROOM, 'Ada']]);
  assert.deepEqual(h.went, [`/meetings/${ROOM}`, `/meetings/${ROOM}`]);
});
