import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DatasetError, collectionRef, parseDataset, referencedCollections, suggestName, validateCollectionName,
} from '../domain/custom-collections.js';
import { mongoCompletions } from '../domain/completion.js';
import { highlightJson, toTable, typeOf, displayValue } from '../domain/json-tree.js';
import { inferSchema } from '../domain/schema.js';
import { cleanMessage, codeFrame, describeFailure, errorLocation } from '../domain/query-error.js';
import { groupSnippets } from '../services/snippets.js';

test('parseDataset accepts arrays, single objects and NDJSON', () => {
  assert.equal(parseDataset('[{"a":1},{"a":2}]').length, 2);
  assert.deepEqual(parseDataset('\uFEFF{"a":1}'), [{ a: 1 }]);
  assert.equal(parseDataset('{"a":1}\n{"a":2}\n').length, 2);
  assert.throws(() => parseDataset(''), DatasetError);
  assert.throws(() => parseDataset('[1,2]'), /not a JSON object/);
  assert.throws(() => parseDataset('{"a":1}\nnope'), /Line 2/);
});

test('collection names follow the server rule', () => {
  assert.equal(validateCollectionName('my_data'), null);
  assert.equal(validateCollectionName('sales-2024.q1'), null);
  assert.match(validateCollectionName('1abc'), /letter/);
  assert.match(validateCollectionName('system.users'), /system/);
  assert.match(validateCollectionName('a..b'), /letter/);
  const full = Array.from({ length: 20 }, (_, i) => `c${i}`);
  assert.match(validateCollectionName('new', { existing: full }), /at most 20/);
  assert.equal(validateCollectionName('c3', { existing: full }), null);
  assert.equal(suggestName('My Data.json'), 'My_Data');
  assert.equal(suggestName('2024.json'), '_2024');
});

test('only referenced custom collections are sent', () => {
  const custom = { users: [{}], sales: [{}], 'q-1': [{}] };
  assert.deepEqual(Object.keys(referencedCollections('db.users.find({})', custom)), ['users']);
  assert.deepEqual(Object.keys(referencedCollections('db.users_v2.find({})', custom)), []);
  assert.deepEqual(Object.keys(referencedCollections('db.orders.aggregate([{$lookup:{from:"sales"}}])', custom)), ['sales']);
  assert.deepEqual(Object.keys(referencedCollections('db.getCollection("q-1").find()', custom)), ['q-1']);
  assert.equal(collectionRef('users'), 'db.users');
  assert.equal(collectionRef('q-1'), 'db.getCollection("q-1")');
});

test('completion suggests collections, methods and operators', () => {
  const collections = [{ name: 'orders', count: 3 }, { name: 'mine', count: 1, custom: true }, { name: 'q-1', count: 0, custom: true }];
  const coll = mongoCompletions('db.or', { collections });
  assert.equal(coll.start, 3);
  assert.equal(coll.items[0].text, 'orders');
  assert.equal(mongoCompletions('db.q', { collections }).items[0].text, 'getCollection("q-1")');
  const methods = mongoCompletions('db.orders.fi', { collections });
  assert.equal(methods.start, 10);
  assert.equal(methods.items[0].text, 'find');
  const chained = mongoCompletions('db.orders.find({}).so');
  assert.equal(chained.items[0].text, 'sort');
  const ops = mongoCompletions('{ amount: { $g');
  assert.equal(ops.start, 12);
  assert.ok(ops.items.every((item) => item.text.startsWith('$')));
  assert.equal(ops.items[0].text, '$group');
  const snip = mongoCompletions('find', { snippets: [{ prefix: 'findAll', name: 'Find All', body: 'db.elite.find({})' }] });
  assert.equal(snip.items[0].text, 'db.elite.find({})');
  assert.equal(mongoCompletions('xyz', {}), null);
});

test('result models: types, table and safe JSON highlighting', () => {
  assert.equal(typeOf({ $oid: 'abc' }), 'objectid');
  assert.equal(typeOf({ $date: '2024-01-01T00:00:00Z' }), 'date');
  assert.equal(displayValue({ $oid: 'abc' }), 'ObjectId("abc")');
  assert.equal(displayValue([1, 2]), 'Array [2]');
  const table = toTable([{ b: 1, _id: 'x' }, { c: { d: 1 } }]);
  assert.deepEqual(table.columns, ['_id', 'b', 'c']);
  assert.deepEqual(table.rows[1], ['', '', '{"d":1}']);
  const out = highlightJson(JSON.stringify({ k: '<img src=x onerror=alert(1)>', n: 2, t: true, z: null }));
  assert.ok(!out.includes('<img'));
  assert.match(out, /mongo-json-key/);
  assert.match(out, /mongo-json-str">&quot;&lt;img/);
  assert.match(out, /mongo-json-num">2/);
  assert.match(out, /mongo-json-bool">true/);
  assert.match(out, /mongo-json-null">null/);
});

test('inferSchema walks nested objects', () => {
  const schema = inferSchema([{ a: 1, b: { c: 'x' } }, { a: 1.5, d: { $oid: '1' }, e: [1] }]);
  assert.deepEqual(schema.a, ['Double', 'Int32']);
  assert.deepEqual(schema['b.c'], ['String']);
  assert.deepEqual(schema.d, ['ObjectId']);
  assert.deepEqual(schema.e, ['Array']);
});

test('query errors map to editor lines with a code frame', () => {
  assert.deepEqual(errorLocation({ line: 2, column: 5 }, 10), { line: 12, column: 5 });
  assert.equal(errorLocation({}), null);
  assert.equal(cleanMessage('Unexpected token (line 2, column 5)'), 'Unexpected token');
  const frame = codeFrame('a\nbcdef\ng', { line: 2, column: 3 });
  assert.deepEqual(frame.map((r) => r.number), [1, 2, 3]);
  assert.equal(frame.caret, 3);
  assert.equal(describeFailure({ status: 429, message: '' }).status, 'rate_limited');
  assert.equal(describeFailure({ isNetwork: true }).status, 'unavailable');
  assert.equal(describeFailure({ code: 'QUERY_FAILED', details: { reason: 'timeout' }, message: 'slow' }).status, 'timeout');
});

test('snippets group by category and filter by text', () => {
  const items = [
    { name: 'Find All', prefix: 'findAll', category: 'Find', tags: ['basic'] },
    { name: 'Group', prefix: 'agg', category: 'Aggregation', tags: [] },
  ];
  assert.deepEqual(groupSnippets(items).map((g) => g.category), ['Find', 'Aggregation']);
  assert.deepEqual(groupSnippets(items, 'basic').map((g) => g.items.length), [1]);
});
