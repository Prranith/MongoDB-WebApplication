import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EventBus } from '../events.js';
import { ViewHost } from '../view.js';

globalThis.document = { body: { dataset: {} } };

const fakeHost = () => ({ cleared: 0, scrollTop: 5, replaceChildren() { this.cleared += 1; } });

function spyBus() {
  const events = new EventBus();
  const mounted = [];
  events.on('view:mounted', (payload) => mounted.push(payload.name));
  return { events, mounted };
}

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

test('a mount clears the host, sets the layout and reports view:mounted', async () => {
  const { events, mounted } = spyBus();
  const host = fakeHost();
  const view = new ViewHost(host, { events });
  let received = null;
  await view.mount((h) => { received = h; }, { layout: 'bare', name: 'paper' });
  assert.equal(received, host);
  assert.equal(host.cleared, 1);
  assert.equal(host.scrollTop, 0);
  assert.equal(document.body.dataset.layout, 'bare');
  assert.deepEqual(mounted, ['paper']);
});

test('a setup that finishes after a newer mount is discarded and cleaned up at once', async () => {
  const { events, mounted } = spyBus();
  const view = new ViewHost(fakeHost(), { events });
  const slow = deferred();
  const calls = [];
  const first = view.mount(async () => { await slow.promise; return () => calls.push('first-cleanup'); }, { name: 'a' });
  const second = await view.mount(() => () => calls.push('second-cleanup'), { name: 'b' });
  slow.resolve();
  const staleDisposer = await first;
  assert.deepEqual(calls, ['first-cleanup']);
  assert.deepEqual(mounted, ['b']);
  staleDisposer();
  assert.deepEqual(calls, ['first-cleanup'], 'a stale disposer never unmounts the newer view');
  second();
  assert.deepEqual(calls, ['first-cleanup', 'second-cleanup']);
});

test('each mount gets a signal that is aborted when the view is replaced', async () => {
  const view = new ViewHost(fakeHost());
  let signal = null;
  await view.mount((host, mount) => { signal = mount.signal; });
  assert.equal(signal.aborted, false);
  await view.mount(() => {});
  assert.equal(signal.aborted, true);
});

test('a disposer unmounts only once and a throwing cleanup is contained', async () => {
  const view = new ViewHost(fakeHost());
  let count = 0;
  const { error } = console;
  console.error = () => {};
  try {
    const dispose = await view.mount(() => () => { count += 1; throw new Error('x'); });
    dispose();
    dispose();
    view.unmount();
  } finally {
    console.error = error;
  }
  assert.equal(count, 1);
});

test('a setup that throws aborts its signal and rejects', async () => {
  const view = new ViewHost(fakeHost(), { events: new EventBus() });
  let seen = null;
  await assert.rejects(view.mount((_, { signal }) => { seen = signal; throw new Error('boom'); }), /boom/);
  assert.equal(seen.aborted, true);
});
