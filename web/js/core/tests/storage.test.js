import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { legacyStorage, LocalStore } from '../storage.js';

class MemoryStorage {
  #map = new Map();
  get length() { return this.#map.size; }
  key(i) { return [...this.#map.keys()][i] ?? null; }
  getItem(key) { return this.#map.has(key) ? this.#map.get(key) : null; }
  setItem(key, value) { this.#map.set(key, String(value)); }
  removeItem(key) { this.#map.delete(key); }
}

afterEach(() => {
  delete globalThis.localStorage;
  delete globalThis.sessionStorage;
});

test('LocalStore: namespaced JSON per scope', () => {
  globalThis.localStorage = new MemoryStorage();
  globalThis.sessionStorage = new MemoryStorage();
  const local = new LocalStore('demo');
  const tab = new LocalStore('demo', { scope: 'session' });
  assert.equal(local.set('a', { x: 1 }), true);
  assert.deepEqual(local.get('a'), { x: 1 });
  assert.equal(globalThis.localStorage.getItem('codeleaf:demo:a'), '{"x":1}');
  assert.equal(tab.get('a', 'none'), 'none');
  tab.set('a', 2);
  assert.equal(globalThis.sessionStorage.getItem('codeleaf:demo:a'), '2');
  local.remove('a');
  assert.equal(local.get('a'), null);
});

test('LocalStore: never throws without storage, on bad JSON or a full quota', () => {
  const store = new LocalStore('demo');
  assert.equal(store.get('a', 7), 7);
  assert.equal(store.set('a', 1), false);
  globalThis.localStorage = new MemoryStorage();
  globalThis.localStorage.setItem('codeleaf:demo:bad', '{');
  assert.equal(store.get('bad', 'fallback'), 'fallback');
  globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  assert.equal(store.set('a', 1), false);
});

test('legacyStorage: reads the old un-namespaced keys', () => {
  assert.deepEqual(legacyStorage.keys('x'), []);
  globalThis.localStorage = new MemoryStorage();
  globalThis.localStorage.setItem('codeleaf_walkthrough_v1', 'done');
  globalThis.localStorage.setItem('codeleaf_walkthrough_v1:bob', 'done');
  globalThis.localStorage.setItem('files', '[1]');
  assert.deepEqual(legacyStorage.keys('codeleaf_walkthrough_v1'), ['codeleaf_walkthrough_v1', 'codeleaf_walkthrough_v1:bob']);
  assert.equal(legacyStorage.text('codeleaf_walkthrough_v1'), 'done');
  assert.deepEqual(legacyStorage.json('files'), [1]);
  assert.equal(legacyStorage.json('codeleaf_walkthrough_v1'), null);
  assert.equal(legacyStorage.text('missing'), null);
});
