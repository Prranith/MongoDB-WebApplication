import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FeatureRegistry, defineFeature } from '../features.js';

const quiet = (fn) => async () => {
  const { info, error } = console;
  console.info = () => {};
  console.error = () => {};
  try { await fn(); } finally { Object.assign(console, { info, error }); }
};

test('features with missing services are skipped and get no styles', quiet(async () => {
  const styles = [];
  const registry = new FeatureRegistry({ loadStyles: (href) => styles.push(href) });
  const setups = [];
  registry.register(
    defineFeature({ name: 'exam', requires: ['exam'], styles: ['/exam.css'], setup: () => setups.push('exam') }),
    defineFeature({ name: 'shell', styles: ['/shell.css'], setup: () => setups.push('shell') }),
  );
  const enabled = await registry.boot({}, ['auth']);
  assert.deepEqual(enabled, ['shell']);
  assert.deepEqual(setups, ['shell']);
  assert.deepEqual(styles, ['/shell.css']);
}));

test('one failing setup does not stop the others', quiet(async () => {
  const registry = new FeatureRegistry({ loadStyles: () => {} });
  registry.register(
    defineFeature({ name: 'broken', setup: () => { throw new Error('boom'); } }),
    defineFeature({ name: 'late', setup: async () => {} }),
  );
  await registry.boot({}, []);
  assert.deepEqual(registry.enabled, ['late']);
  assert.ok(registry.isEnabled('late'));
  assert.ok(!registry.isEnabled('broken'));
}));

test('setup receives the context', quiet(async () => {
  const ctx = { marker: 1 };
  let seen = null;
  const registry = new FeatureRegistry({ loadStyles: () => {} });
  registry.register(defineFeature({ name: 'a', setup: (c) => { seen = c; } }));
  await registry.boot(ctx, []);
  assert.equal(seen, ctx);
}));

test('defineFeature validates and fills defaults', () => {
  assert.throws(() => defineFeature({ name: 'x' }));
  const feature = defineFeature({ name: 'x', setup() {} });
  assert.deepEqual(feature.requires, []);
  assert.deepEqual(feature.styles, []);
});
