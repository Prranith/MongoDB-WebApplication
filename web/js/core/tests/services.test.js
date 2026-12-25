import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ServiceCatalog } from '../services.js';

test('the catalog answers has() and lists unique names', () => {
  const catalog = new ServiceCatalog(['exam', 'auth', 'exam']);
  assert.ok(catalog.has('exam'));
  assert.ok(!catalog.has('meeting'));
  assert.deepEqual([...catalog.list], ['exam', 'auth']);
});

test('the catalog and its list are read-only', () => {
  const catalog = new ServiceCatalog(['exam']);
  assert.ok(Object.isFrozen(catalog));
  assert.ok(Object.isFrozen(catalog.list));
  assert.throws(() => { catalog.list.push('x'); });
  assert.deepEqual([...new ServiceCatalog().list], []);
});
