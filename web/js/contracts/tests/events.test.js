import assert from 'node:assert/strict';
import { test } from 'node:test';

import { APP_EVENTS } from '../events.js';

test('APP_EVENTS is frozen and every name is unique', () => {
  assert.ok(Object.isFrozen(APP_EVENTS));
  const values = Object.values(APP_EVENTS);
  assert.equal(new Set(values).size, values.length);
});

test('event names keep the strings existing listeners use', () => {
  assert.equal(APP_EVENTS.AUTH_REQUIRED, 'auth:required');
  assert.equal(APP_EVENTS.HTTP_RATE_LIMITED, 'http:rate-limited');
  assert.equal(APP_EVENTS.ROUTE_CHANGED, 'route:changed');
  assert.equal(APP_EVENTS.VIEW_MOUNTED, 'view:mounted');
  assert.equal(APP_EVENTS.APP_READY, 'app:ready');
});
