import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MyExamsList } from '../presenters/my-exams-list.js';

const ui = () => ({ errors: [], toastError(error) { this.errors.push(error.message); } });

test('loads the first page, then appends "Show more" pages', async () => {
  const calls = [];
  const exams = {
    mine: async (query) => {
      calls.push(query);
      return query.cursor ? { items: [{ roomId: 'b' }], total: 2, nextCursor: null } : { items: [{ roomId: 'a' }], total: 2, nextCursor: 'c1' };
    },
  };
  const listed = [];
  const list = new MyExamsList({ exams, remembered: () => [], ui: ui(), onItems: (items) => listed.push(items.length) });
  await list.load();
  assert.equal(list.state.get('phase'), 'ready');
  await list.load({ more: true });
  assert.deepEqual(list.state.get('items').map((i) => i.roomId), ['a', 'b']);
  assert.deepEqual(calls.map((q) => q.cursor), [undefined, 'c1']);
  assert.deepEqual(listed, [1, 2]);
});

test('an unreachable server shows the rooms remembered on this device', async () => {
  const listed = [];
  const list = new MyExamsList({
    exams: { mine: async () => { throw Object.assign(new TypeError('Failed to fetch')); } },
    remembered: () => [{ roomId: 'r9', role: 'mentor', title: 'Old', savedAt: 1 }],
    ui: ui(),
    onItems: (items) => listed.push(items.map((i) => i.roomId)),
  });
  await list.load();
  assert.equal(list.state.get('phase'), 'offline');
  assert.deepEqual(listed, [list.rememberedItems().map((i) => i.roomId)]);
});

test('a refused request is an error, not offline', async () => {
  const list = new MyExamsList({ exams: { mine: async () => { throw Object.assign(new Error('Sign in'), { status: 401 }); } }, remembered: () => [], ui: ui() });
  await list.load();
  assert.equal(list.state.get('phase'), 'error');
  assert.equal(list.state.get('error'), 'Sign in');
});

test('a failed "Show more" toasts and still repaints', async () => {
  let n = 0;
  const port = ui();
  const list = new MyExamsList({
    exams: { mine: async () => { n += 1; if (n > 1) throw new Error('flaky'); return { items: [{ roomId: 'a' }], nextCursor: 'c' }; } },
    remembered: () => [], ui: port,
  });
  await list.load();
  let repaints = 0;
  list.state.subscribe(() => { repaints += 1; });
  await list.load({ more: true });
  assert.deepEqual(port.errors, ['flaky']);
  assert.equal(repaints, 1);
  assert.equal(list.setFilter(''), false);
});
