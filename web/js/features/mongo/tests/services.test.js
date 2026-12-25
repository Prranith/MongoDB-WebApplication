import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MongoCatalog } from '../services/catalog.js';
import { insertQuery } from '../services/query-insert.js';
import {
  LazyTree, ResultRendererRegistry, createResultRenderers, emptyRenderer, jsonRenderer, tableRenderer, treeRenderer,
} from '../views/result-renderers.js';

/** A workbench whose storage keeps values in memory. */
function fakeWorkbench(active = null) {
  const data = new Map();
  const calls = [];
  return {
    calls,
    accountId: () => 'alice',
    storage: () => ({ get: (key, fallback) => (data.has(key) ? data.get(key) : fallback), set: (key, value) => { data.set(key, value); return true; } }),
    on: () => () => {},
    activeFile: () => active,
    insertText: (text) => calls.push(['insert', text]),
    createFile: (name, content) => calls.push(['create', name, content]),
  };
}

test('result renderers: a registry of strategies picked by mode', () => {
  const registry = createResultRenderers();
  assert.deepEqual(registry.modes(), [['tree', 'Tree'], ['table', 'Table'], ['json', 'JSON']]);
  assert.equal(registry.pick('table', [{ a: 1 }]), tableRenderer);
  assert.equal(registry.pick('json', [{ a: 1 }]), jsonRenderer);
  assert.equal(registry.pick('unknown', [{ a: 1 }]), treeRenderer, 'unknown modes fall back to the first renderer');
  assert.equal(registry.pick('table', []), emptyRenderer, 'no documents: the empty renderer whatever the mode');
  assert.equal(treeRenderer.expandable, true);
  assert.ok(!tableRenderer.expandable && !jsonRenderer.expandable);
  assert.throws(() => new ResultRendererRegistry({ renderers: [treeRenderer, treeRenderer], empty: emptyRenderer }), /already registered/);
});

test('lazy tree: leaves inline, containers as closed nodes that remember their value', () => {
  const tree = new LazyTree();
  assert.match(String(tree.node('name', 'Ada')), /mongo-tree-leaf.*mongo-tree-key">name<.*Ada/s);
  const node = String(tree.node('1', { a: { b: 1 } }, true));
  assert.match(node, /<details class="mongo-tree-node" data-node="0" open>/);
  assert.match(node, /data-pending="true"/);
  assert.match(String(tree.node('2', [1, 2])), /data-node="1"/);
});

test('catalog: schemas and samples come from the user\'s data or the API', async () => {
  const requests = [];
  const api = {
    schema: async (name) => { requests.push(['schema', name]); return { fields: { _id: ['objectId'] } }; },
    sample: async (name, { limit }) => { requests.push(['sample', name, limit]); return { documents: [{ _id: 1 }] }; },
  };
  const catalog = new MongoCatalog({ api });
  catalog.attach(fakeWorkbench());
  catalog.save('mine', [{ a: 1 }, { a: 2, b: 'x' }]);

  assert.deepEqual(Object.keys(catalog.customSchema('mine')).sort(), ['a', 'b']);
  assert.equal(catalog.customSchema('users'), null);
  assert.deepEqual(await catalog.schema('users'), { _id: ['objectId'] });
  assert.deepEqual(await catalog.sample('mine', 1), [{ a: 1 }]);
  assert.deepEqual(await catalog.sample('users', 20), [{ _id: 1 }]);
  assert.deepEqual(requests, [['schema', 'users'], ['sample', 'users', 20]]);
});

test('insertQuery: into the open .mongodb file, else a new query file', () => {
  const open = fakeWorkbench({ path: 'q.mongodb', readOnly: false });
  insertQuery(open, 'db.users.find({})', 'users.mongodb');
  assert.deepEqual(open.calls, [['insert', 'db.users.find({})']]);

  for (const active of [null, { path: 'a.py', readOnly: false }, { path: 'x.mongo', readOnly: true }]) {
    const other = fakeWorkbench(active);
    insertQuery(other, 'db.x.find()', 'query.mongodb');
    assert.deepEqual(other.calls, [['create', 'query.mongodb', 'db.x.find()\n']]);
  }
});
