import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PARTICIPANT_ACTIONS, ParticipantMonitor, visibleParticipants } from '../presenters/participant-monitor.js';

const people = [
  { studentId: 's2', name: 'Bea', rollNo: '21CS002', branch: 'CSE' },
  { studentId: 's1', name: 'Al', rollNo: '21CS001', branch: 'ECE' },
];

function fakeUi() {
  const calls = [];
  return { calls, toast: (m, o) => calls.push(['toast', m, o?.kind]), toastError: (e) => calls.push(['error', e.message]) };
}

function monitorWith(exams, status = 'live') {
  const ui = fakeUi();
  const monitor = new ParticipantMonitor({ exams, getExam: () => ({ roomId: 'r1', status }), ui });
  return { monitor, ui };
}

test('visible participants are searched locally and ordered by roll number', () => {
  assert.deepEqual(visibleParticipants(people, '').map((p) => p.studentId), ['s1', 's2']);
  assert.deepEqual(visibleParticipants(people, 'ece').map((p) => p.studentId), ['s1']);
});

test('load passes the server filter and repaints through the store', async () => {
  const requests = [];
  const { monitor } = monitorWith({ participants: async (room, q) => { requests.push([room, q]); return { items: people, total: 2, nextCursor: 'c1' }; } });
  let changes = 0;
  monitor.state.subscribe(() => { changes += 1; });
  monitor.setFilter('removed');
  await monitor.load();
  assert.deepEqual(requests, [['r1', { limit: 1000, state: 'removed' }]]);
  assert.equal(monitor.state.get('total'), 2);
  assert.equal(monitor.state.get('nextCursor'), 'c1');
  assert.ok(changes >= 2);
});

test('load errors become state, load-more appends the next page', async () => {
  let call = 0;
  const { monitor } = monitorWith({
    participants: async (room, q) => {
      call += 1;
      if (call === 1) throw new Error('down');
      return q.cursor ? { items: [people[1]], nextCursor: null } : { items: [people[0]], total: 2, nextCursor: 'c1' };
    },
  });
  await monitor.load();
  assert.equal(monitor.state.get('error'), 'down');
  await monitor.load();
  await monitor.loadMore();
  assert.deepEqual(monitor.state.get('items').map((p) => p.studentId), ['s2', 's1']);
  assert.equal(monitor.state.get('nextCursor'), null);
});

test('participant actions are commands that report success or failure', async () => {
  const seen = [];
  const exams = {
    removeParticipant: async (room, id, choice) => seen.push(['remove', room, id, choice]),
    reinstate: async () => { throw new Error('nope'); },
  };
  const { monitor, ui } = monitorWith(exams);
  assert.equal(await monitor.act('remove', people[0], { keepScore: true }), true);
  assert.deepEqual(seen, [['remove', 'r1', 's2', { keepScore: true }]]);
  assert.equal(await monitor.act('reinstate', people[0]), false);
  assert.deepEqual(ui.calls, [['toast', 'Bea was removed.', 'success'], ['error', 'nope']]);
  assert.deepEqual(Object.keys(PARTICIPANT_ACTIONS), ['remove', 'reinstate', 'finish']);
});

test('polling is faster while the exam is live', () => {
  assert.ok(monitorWith({}, 'live').monitor.pollDelay() < monitorWith({}, 'waiting').monitor.pollDelay());
});
