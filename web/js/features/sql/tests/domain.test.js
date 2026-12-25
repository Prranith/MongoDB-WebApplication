import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertCell, joinCells, removeCell, splitCells, statementLine, statementRanges } from '../domain/notebook.js';
import { cellText, isMutation, resultCount, shouldKeepSnapshot, summarize, tablesFromSnapshot } from '../domain/results.js';
import { describeSqlFailure } from '../domain/failure.js';
import { sqlCompletions } from '../domain/completion.js';
import { toCsv } from '../views/results.js';

test('notebook cells split on markers and round-trip', () => {
  const source = 'select 1;\n\n-- %%\nselect 2;\n-- cell two\n';
  const cells = splitCells(source);
  assert.deepEqual(cells, ['select 1;', 'select 2;', '']);
  assert.deepEqual(splitCells(joinCells(cells)), cells);
  assert.deepEqual(splitCells('-- %%\nselect 1'), ['select 1']);
  assert.deepEqual(splitCells(''), ['']);
});

test('without markers, cells split on top-level semicolons only', () => {
  assert.deepEqual(splitCells("select ';' as a; -- x;\nselect 2"), ["select ';' as a;", '-- x;\nselect 2']);
  assert.deepEqual(splitCells('/* a; b */ select 1; select 2;'), ['/* a; b */ select 1;', 'select 2;']);
  assert.deepEqual(statementRanges('select 1;\n\n  select 2;').map((r) => r.line), [1, 3]);
  assert.equal(statementLine('-- intro;\nselect 1;\n\nselect x;', 2), 4);
});

test('insert and remove cells', () => {
  assert.deepEqual(insertCell(['a', 'b'], 1), ['a', '', 'b']);
  assert.deepEqual(removeCell(['a', 'b'], 0), ['b']);
  assert.deepEqual(removeCell(['a'], 0), ['']);
});

test('snapshots are kept only once a file changes data', () => {
  assert.equal(isMutation('-- note\nINSERT INTO t VALUES (1)'), true);
  assert.equal(isMutation('WITH x AS (SELECT 1) DELETE FROM t WHERE id IN x'), true);
  assert.equal(isMutation('select * from users'), false);
  assert.equal(shouldKeepSnapshot({ hadSnapshot: false, operation: 'select', query: 'select 1' }), false);
  assert.equal(shouldKeepSnapshot({ hadSnapshot: true, operation: 'select', query: 'select 1' }), true);
  assert.equal(shouldKeepSnapshot({ hadSnapshot: false, operation: 'update', query: 'update t set a=1 where b=1' }), true);
  assert.equal(shouldKeepSnapshot({ hadSnapshot: false, operation: 'script', query: 'select 1; select 2' }), false);
  assert.equal(shouldKeepSnapshot({ hadSnapshot: false, operation: 'script', query: 'select 1; create table x(a)' }), true);
});

test('summaries, counts and cell text', () => {
  assert.equal(summarize({ operation: 'select', rowCount: 1 }), '1 row');
  assert.equal(summarize({ operation: 'update', affectedRows: 3 }), 'UPDATE · 3 rows affected');
  assert.equal(summarize({ operation: 'script', statements: 2, affectedRows: 1, rowCount: 4 }), '2 statements · 1 row affected · 4 rows');
  assert.equal(resultCount({ operation: 'delete', affectedRows: 2, rowCount: 0 }), 2);
  assert.equal(cellText(null), 'NULL');
  assert.equal(cellText({ a: 1 }), '{"a":1}');
  assert.equal(toCsv(['a', 'b'], [[1, 'x,y'], [null, 'q"']]), 'a,b\n1,"x,y"\n,"q"""');
});

test('tablesFromSnapshot summarises schema and rows', () => {
  const tables = tablesFromSnapshot({ users: { schema: [{ name: 'id', type: 'INTEGER', pk: 1 }], rows: [{ id: 1 }, { id: 2 }] } });
  assert.deepEqual(tables, [{ name: 'users', rowCount: 2, columns: [{ name: 'id', type: 'INTEGER', pk: true, notnull: false }] }]);
});

test('failures point at the failing statement', () => {
  const source = 'select 1;\n\nselect * from nope;';
  const failure = describeSqlFailure({ code: 'QUERY_FAILED', message: 'Statement 2: no such table: nope', details: { statement: 2 } }, source, 5);
  assert.equal(failure.message, 'no such table: nope');
  assert.equal(failure.statement, 2);
  assert.equal(failure.line, 8);
  assert.equal(failure.text, 'select * from nope;');
  assert.equal(describeSqlFailure({ status: 429 }).status, 'rate_limited');
  assert.equal(describeSqlFailure({ code: 'QUERY_FAILED', message: 'slow', details: { reason: 'timeout', statement: 1 } }, 'select 1').status, 'timeout');
});

test('completion offers tables after FROM and columns after a dot', () => {
  const tables = [{ name: 'users', rowCount: 3, columns: [{ name: 'userId', type: 'TEXT' }, { name: 'name', type: 'TEXT' }] }, { name: 'orders', columns: [] }];
  assert.deepEqual(sqlCompletions('SELECT * FROM us', tables).items.map((i) => i.text), ['users']);
  assert.deepEqual(sqlCompletions('SELECT users.na', tables).items.map((i) => i.text), ['name']);
  assert.deepEqual(sqlCompletions('SELECT user', tables).items.map((i) => i.text), ['users', 'userId']);
  assert.equal(sqlCompletions('SELECT x.', tables), null);
});
