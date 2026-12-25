import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EventBus } from '../events.js';
import { Router, safeDecode } from '../router.js';

const ORIGIN = 'http://app.test';
const listeners = {};

function setPath(path) {
  const url = new URL(path, ORIGIN);
  Object.assign(globalThis.location, { pathname: url.pathname, search: url.search, href: url.href });
}

globalThis.location = { origin: ORIGIN, pathname: '/', search: '', href: `${ORIGIN}/` };
globalThis.history = {
  pushState: (_state, _title, path) => setPath(path),
  replaceState: (_state, _title, path) => setPath(path),
};
globalThis.window = { addEventListener: (type, fn) => { listeners[`window:${type}`] = fn; } };
globalThis.document = { title: '', addEventListener: (type, fn) => { listeners[`document:${type}`] = fn; } };

function makeRouter(options = {}) {
  const events = new EventBus();
  const changes = [];
  events.on('route:changed', ({ path }) => changes.push(path));
  return { router: new Router({ events, ...options }), changes };
}

test('params are decoded, and a malformed escape is kept as typed', async () => {
  const { router } = makeRouter();
  const seen = [];
  router.add('/exams/:roomId', ({ params }) => { seen.push(params.roomId); });
  setPath('/exams/a%20b');
  await router.start();
  await router.navigate('/exams/%E0');
  assert.deepEqual(seen, ['a b', '%E0']);
  assert.equal(safeDecode('%ZZ'), '%ZZ');
});

test('a slow handler overtaken by a newer navigation is discarded and cleaned up', async () => {
  const { router, changes } = makeRouter();
  let release;
  const calls = [];
  router.add('/slow', () => new Promise((resolve) => { release = () => resolve(() => calls.push('slow-cleanup')); }));
  router.add('/fast', () => () => calls.push('fast-cleanup'));
  router.add('/other', () => {});
  setPath('/');
  const slow = router.navigate('/slow');
  await router.navigate('/fast');
  release();
  await slow;
  assert.deepEqual(calls, ['slow-cleanup']);
  assert.deepEqual(changes, ['/fast']);
  await router.navigate('/other');
  assert.deepEqual(calls, ['slow-cleanup', 'fast-cleanup']);
  assert.deepEqual(changes, ['/fast', '/other']);
});

test('unknown paths go to the fallback', async () => {
  const { router, changes } = makeRouter();
  const missing = [];
  router.fallback(({ path }) => { missing.push(path); });
  await router.navigate('/nowhere');
  assert.deepEqual(missing, ['/nowhere']);
  assert.deepEqual(changes, []);
});

function click(href) {
  const anchor = { href: new URL(href, ORIGIN).href, target: '', dataset: {}, hasAttribute: () => false };
  const event = {
    defaultPrevented: false, button: 0, target: { closest: () => anchor },
    preventDefault() { this.defaultPrevented = true; },
  };
  listeners['document:click'](event);
  return event.defaultPrevented;
}

test('links to server paths are left to the browser; app links are intercepted', async () => {
  const external = /^\/(api|assets)\/|^\/(about|faq)$/;
  const { router } = makeRouter({ isExternalPath: (path) => external.test(path) });
  router.add('/workspace', () => {});
  setPath('/');
  await router.start();
  assert.equal(click('/about'), false);
  assert.equal(click('/api/x'), false);
  assert.equal(click('https://elsewhere.test/workspace'), false);
  assert.equal(click('/workspace'), true);
  assert.equal(location.pathname, '/workspace');
});
