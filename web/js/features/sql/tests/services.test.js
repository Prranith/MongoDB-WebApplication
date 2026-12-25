import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bareIdent, quoteIdent, rowObjects } from '../domain/results.js';
import { SqlTables } from '../services/tables.js';

function fakeSandboxes(snapshots = {}) {
  return { get: (path) => snapshots[path] ?? null };
}

test('identifiers: bare when plain, quoted (with doubled quotes) otherwise', () => {
  assert.equal(bareIdent('users'), 'users');
  assert.equal(bareIdent('order items'), '"order items"');
  assert.equal(quoteIdent('a"b'), '"a""b"');
  assert.deepEqual(rowObjects({ columns: ['id', 'name'], rows: [[1, 'Ada']] }), [{ id: 1, name: 'Ada' }]);
});

test('table preview: snapshot rows first, else the server on the file\'s data', async () => {
  const requests = [];
  const api = { query: async (request) => { requests.push(request); return { columns: ['id'], rows: [[1], [2]] }; } };
  const snapshot = { users: { rows: [{ id: 9 }, { id: 8 }, { id: 7 }] } };
  const tables = new SqlTables({ api, sandboxes: fakeSandboxes({ 'a.sql': snapshot }) });

  assert.deepEqual(await tables.preview('a.sql', 'users', 2), [{ id: 9 }, { id: 8 }]);
  assert.equal(requests.length, 0);

  assert.deepEqual(await tables.preview('a.sql', 'orders', 20), [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(requests[0], { query: 'SELECT * FROM "orders" LIMIT 20', limit: 20, tables: snapshot });

  await tables.preview(null, 'orders', 5);
  assert.deepEqual(requests[1], { query: 'SELECT * FROM "orders" LIMIT 5', limit: 5 });
});
