import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DatasetManager, MAX_DATASET_BYTES } from '../presenters/dataset-manager.js';

function port({ prompt = 'orders', confirm = true } = {}) {
  const calls = [];
  return {
    calls,
    toast: (m, o) => calls.push([o?.kind ?? 'info', m]),
    toastError: (e) => calls.push(['error', e.message]),
    prompt: async () => prompt,
    confirm: async () => confirm,
  };
}
const file = (name, text, size = text.length) => ({ name, size, text: async () => text });

test('uploads a CSV under the chosen name and reports the row count', async () => {
  const ui = port({ prompt: ' orders ' });
  const changes = [];
  const exams = { addDataset: async (room, body) => ({ datasetId: 'd1', name: body.name, docCount: body.documents.length, room }) };
  const manager = new DatasetManager({ exams, roomId: 'r1', datasets: [], ui, onChange: (d) => changes.push(d.length) });
  const created = await manager.upload(file('orders.csv', 'id,total\n1,5\n2,7\n'));
  assert.equal(created.name, 'orders');
  assert.equal(created.docCount, 2);
  assert.deepEqual(changes, [1]);
  assert.deepEqual(ui.calls, [['success', 'Uploaded orders: 2 rows.']]);
});

test('refuses oversized, invalid and empty files before asking for a name', async () => {
  const ui = port();
  const manager = new DatasetManager({ exams: {}, roomId: 'r1', datasets: [], ui });
  assert.equal(await manager.upload(file('big.json', '[]', MAX_DATASET_BYTES + 1)), null);
  assert.equal(await manager.upload(file('bad.json', '{nope')), null);
  assert.equal(await manager.upload(file('empty.json', '[]')), null);
  assert.deepEqual(ui.calls.map(([kind]) => kind), ['error', 'error', 'warning']);
});

test('deleting a dataset in use explains which questions block it', async () => {
  const ui = port();
  const inUse = Object.assign(new Error('in use'), { code: 'DATASET_IN_USE', details: { questionIds: ['q1', 'q2'] } });
  const exams = { removeDataset: async () => { throw inUse; } };
  const manager = new DatasetManager({ exams, roomId: 'r1', datasets: [{ datasetId: 'd1', name: 'orders' }], ui });
  assert.equal(await manager.remove('d1'), false);
  assert.deepEqual(ui.calls, [['error', 'orders is used by 2 question(s). Unselect it there first.']]);
  assert.equal(manager.datasets.length, 1);
});

test('a confirmed delete removes the dataset; a cancelled one does nothing', async () => {
  const removed = [];
  const exams = { removeDataset: async (room, id) => removed.push(id) };
  const kept = new DatasetManager({ exams, roomId: 'r1', datasets: [{ datasetId: 'd1', name: 'a' }], ui: port({ confirm: false }) });
  assert.equal(await kept.remove('d1'), false);
  const manager = new DatasetManager({ exams, roomId: 'r1', datasets: [{ datasetId: 'd1', name: 'a' }], ui: port() });
  assert.equal(await manager.remove('d1'), true);
  assert.deepEqual(removed, ['d1']);
  assert.deepEqual(manager.datasets, []);
});
